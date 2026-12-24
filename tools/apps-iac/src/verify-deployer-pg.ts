import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { PgClient, layer as pgLayer } from "@effect/sql-pg/PgClient";
import { runCommand, withKind } from "@homelab/bootstrap-iac/kind";
import type { KindCluster } from "@homelab/bootstrap-iac/kind";
import {
  Console,
  Effect,
  Option,
  Redacted,
  Result,
  Schema,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { reconcileManifests } from "./deployer.ts";

const nodeImage =
  "kindest/node:v1.36.4@sha256:099e049362a1526b2db71494e1947aae99bd16290d7c895f2b7ea312e3cbfaed";
const postgresImage =
  "mirror.gcr.io/library/postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325";
const stack = "homelab-deployer";
const stage = "regular";
const lock = `alchemy:${stack}/${stage}`;
const ssa = ["apply", "--server-side", "--force-conflicts"];

const postgres = {
  apiVersion: "v1",
  items: [
    {
      apiVersion: "v1",
      kind: "Pod",
      metadata: { labels: { app: "postgres" }, name: "postgres" },
      spec: {
        containers: [
          {
            env: [{ name: "POSTGRES_HOST_AUTH_METHOD", value: "trust" }],
            image: postgresImage,
            name: "postgres",
            readinessProbe: {
              exec: { command: ["pg_isready", "-h", "127.0.0.1"] },
            },
          },
        ],
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: "postgres" },
      spec: { ports: [{ port: 5432 }], selector: { app: "postgres" } },
    },
  ],
  kind: "List",
};

const workload = (revision: "old" | "desired" | "next", rollback = false) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: {
    annotations: {
      "deployer.homelab/revision": revision,
      ...(rollback ? { "deployer.homelab/rollback-id": "kind-spike" } : {}),
    },
    name: "state-spike",
    namespace: "default",
  },
  spec: {
    replicas: 0,
    selector: { matchLabels: { app: "state-spike" } },
    template: {
      metadata: { labels: { app: "state-spike" } },
      spec: { containers: [{ image: `nginx:${revision}`, name: "app" }] },
    },
  },
});

const LiveWorkload = Schema.Struct({
  metadata: Schema.Struct({
    annotations: Schema.Record(Schema.String, Schema.String),
    generation: Schema.Int,
    managedFields: Schema.Array(
      Schema.Struct({ manager: Schema.String, operation: Schema.String })
    ),
    resourceVersion: Schema.String,
    uid: Schema.String,
  }),
  spec: Schema.Struct({
    template: Schema.Struct({
      spec: Schema.Struct({
        containers: Schema.Tuple([Schema.Struct({ image: Schema.String })]),
      }),
    }),
  }),
});
const decodeWorkload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LiveWorkload)
);
const image = (object: typeof LiveWorkload.Type) =>
  object.spec.template.spec.containers[0].image;

class VerificationError extends Schema.TaggedError<
  VerificationError,
  { readonly brand: unique symbol }
>()("VerificationError", { message: Schema.String }) {}

const check = (condition: boolean, message: string) =>
  condition ? Effect.void : Effect.fail(new VerificationError({ message }));

const kubectl = (
  kind: KindCluster,
  args: readonly string[],
  { input, capture }: { input?: unknown; capture?: boolean } = {}
) =>
  runCommand(
    "kubectl",
    ["--kubeconfig", kind.kubeconfig, "--namespace", "default", ...args],
    {
      ...kind,
      input: JSON.stringify(input),
      stdout: capture ? "capture" : "inherit",
    }
  );

const forwardPort = Effect.fnUntraced(function* forwardPort(kind: KindCluster) {
  const spawner = yield* ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(
      "kubectl",
      [
        "--kubeconfig",
        kind.kubeconfig,
        "--namespace",
        "default",
        "port-forward",
        "--address",
        "127.0.0.1",
        "service/postgres",
        ":5432",
      ],
      { env: kind.env, forceKillAfter: "2 seconds", stderr: "inherit" }
    )
  );
  const port = yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filterMap((line) => {
      const forwarded =
        /^Forwarding from 127\.0\.0\.1:(?<port>\d+) -> 5432$/u.exec(line)
          ?.groups?.["port"];
      return forwarded === undefined
        ? Result.failVoid
        : Result.succeed(forwarded);
    }),
    Stream.runHead,
    Effect.timeout("30 seconds")
  );
  if (Option.isNone(port)) {
    return yield* new VerificationError({
      message: `Postgres port-forward exited before becoming ready (exit ${yield* child.exitCode})`,
    });
  }
  return Redacted.make(
    `postgresql://postgres@127.0.0.1:${port.value}/postgres?sslmode=disable`
  );
});

const verifyState = Effect.fnUntraced(function* verifyState(
  kind: KindCluster,
  postgresStateUrl: Redacted.Redacted<string>
) {
  const sql = yield* PgClient;
  const desired = workload("desired");
  const reconcile = (manifest = desired, state = "state", onlyLegacy = false) =>
    reconcileManifests({
      kubeconfig: kind.kubeconfig,
      manifests: [manifest],
      onlyLegacy,
      postgresStateUrl,
      stage,
      stateDir: path.join(kind.scratch, state),
    }).pipe(Effect.timeout("30 seconds"));
  const apply = (input: unknown, manager: string, dryRun = false) =>
    kubectl(
      kind,
      [
        ...ssa,
        `--field-manager=${manager}`,
        ...(dryRun ? ["--dry-run=server"] : []),
        "-f",
        "-",
      ],
      { input }
    );
  const live = kubectl(
    kind,
    ["get", "deployment", "state-spike", "--show-managed-fields", "-o", "json"],
    { capture: true }
  ).pipe(Effect.flatMap(decodeWorkload));
  const resources = sql<{ readonly snapshot: string }>`
    select jsonb_build_array(data, updated_at)::text as snapshot
    from alchemy_resource_state where stack = ${stack} and stage = ${stage}
  `;

  yield* apply(workload("old"), "deployer");
  const seeded = yield* live;
  yield* check(
    seeded.metadata.managedFields.some(
      ({ manager, operation }) =>
        manager === "deployer" && operation === "Apply"
    ),
    "Seeding did not establish deployer SSA ownership"
  );
  yield* reconcile();
  const deployed = yield* live;
  const rows = yield* resources;
  const [row] = rows;
  if (rows.length !== 1 || row === undefined) {
    return yield* new VerificationError({
      message: "Expected one persisted Postgres resource row",
    });
  }
  const unchangedState = resources.pipe(
    Effect.map(
      (current) => current.length === 1 && current[0]?.snapshot === row.snapshot
    )
  );
  yield* check(
    image(deployed) === "nginx:desired" &&
      deployed.metadata.uid === seeded.metadata.uid &&
      deployed.metadata.managedFields.some(
        ({ manager, operation }) =>
          manager === "alchemy" && operation === "Apply"
      ) &&
      !deployed.metadata.managedFields.some(
        ({ manager }) => manager === "deployer"
      ),
    "Alchemy did not take over the same workload and retire deployer ownership"
  );
  yield* Console.log(
    "PASS: Postgres resource state persisted; Alchemy took SSA ownership and retired deployer"
  );

  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
      const result = yield* Effect.result(reconcile(workload("next")));
      yield* check(
        result._tag === "Failure" &&
          result.failure._tag === "StateStoreError" &&
          result.failure.message?.includes(
            `another deploy holds the Postgres state lock '${lock}'`
          ) === true,
        "Expected the second Postgres session to be rejected by advisory lock contention"
      );
    })
  );
  yield* check(
    (yield* live).metadata.generation === deployed.metadata.generation &&
      (yield* unchangedState),
    "The contending pass changed the workload or state"
  );
  yield* Console.log(
    "PASS: competing Postgres advisory lock blocked reconcile before it changed the workload"
  );

  yield* reconcile(desired, "fresh-state");
  const repeated = yield* live;
  yield* check(
    repeated.metadata.generation === deployed.metadata.generation &&
      (yield* unchangedState),
    "Repeated reconcile changed deployment generation or persisted resource state"
  );
  yield* reconcile(desired, "fresh-state", true);
  yield* Console.log(
    "PASS: repeated reconcile reused Postgres state with no generation or state change"
  );

  const rollback = workload("old", true);
  const previous = {
    ...rollback,
    metadata: {
      ...rollback.metadata,
      resourceVersion: repeated.metadata.resourceVersion,
      uid: repeated.metadata.uid,
    },
  };
  yield* apply(previous, "alchemy", true);
  yield* apply(previous, "alchemy");
  const rolledBack = yield* live;
  yield* check(
    image(rolledBack) === "nginx:old" &&
      rolledBack.metadata.uid === deployed.metadata.uid &&
      rolledBack.metadata.annotations["deployer.homelab/rollback-id"] ===
        "kind-spike" &&
      (yield* unchangedState),
    "Rollback did not change live intent independently of Postgres state"
  );
  yield* reconcile();
  yield* check(
    (yield* live).metadata.generation === rolledBack.metadata.generation &&
      (yield* unchangedState),
    "An unchanged persisted plan unexpectedly overwrote the rollback"
  );
  yield* reconcile(workload("next"));
  const next = yield* live;
  const nextRows = yield* resources;
  yield* check(
    image(next) === "nginx:next" &&
      next.metadata.uid === deployed.metadata.uid &&
      next.metadata.annotations["deployer.homelab/rollback-id"] === undefined &&
      nextRows.length === 1 &&
      nextRows[0]?.snapshot !== row.snapshot,
    "New desired inputs did not reconcile the rolled-back workload and update state"
  );
  yield* Console.log(
    "PASS: rollback changed live intent only; unchanged inputs preserved rollback; new desired inputs converged"
  );
});

export const withKindPostgres = <A, E, R>(
  cluster: string,
  use: (
    kind: KindCluster,
    url: Redacted.Redacted<string>
  ) => Effect.Effect<A, E, R>
) =>
  withKind(
    {
      acquire: (kind) =>
        runCommand(
          "kind",
          [
            "create",
            "cluster",
            "--name",
            cluster,
            "--kubeconfig",
            kind.kubeconfig,
            "--image",
            nodeImage,
            "--wait",
            "90s",
          ],
          kind
        ),
      cluster,
      release: (kind) =>
        runCommand("kind", ["delete", "cluster", "--name", cluster], kind),
      scratchPrefix: "deployer-pg-",
    },
    (kind) =>
      Effect.gen(function* () {
        yield* kubectl(kind, ["apply", "-f", "-"], { input: postgres });
        yield* kubectl(kind, [
          "wait",
          "--for=condition=Ready",
          "pod/postgres",
          "--timeout=180s",
        ]);
        const url = yield* forwardPort(kind);
        return yield* use(kind, url);
      })
  );

const [, entry] = process.argv;
if (
  entry !== undefined &&
  pathToFileURL(realpathSync(entry)).href === import.meta.url
) {
  NodeRuntime.runMain(
    withKindPostgres(`deployer-pg-${randomUUID()}`, (kind, url) =>
      verifyState(kind, url).pipe(
        Effect.provide(pgLayer({ url })),
        Effect.timeout("3 minutes")
      )
    ).pipe(Effect.provide(NodeServices.layer))
  );
}
