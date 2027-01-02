import { isDeepStrictEqual } from "node:util";

import { Data, Effect, FileSystem, Schema } from "effect";
import { Argument, Command } from "effect/cli";
import { catch as catchEffect } from "effect/Effect";
import { parseAllDocuments } from "yaml";

import { isMain, print, printStatus, run } from "./cli.ts";
import { inputPath } from "./files.ts";

const dependencyPolicies = [
  "default-deny",
  "server-dependencies",
  "server-to-db",
  "server-to-cache",
] as const;
const workloads = ["immich-server", "immich-db", "immich-cache"] as const;

class InvalidInput extends Data.TaggedError("InvalidInput")<
  Record<never, never>
> {}

const Metadata = Schema.Struct({
  name: Schema.String,
  namespace: Schema.Literal("photos"),
});

const NetworkPolicy = Schema.Struct({
  apiVersion: Schema.Literal("networking.k8s.io/v1"),
  kind: Schema.Literal("NetworkPolicy"),
  metadata: Metadata,
  spec: Schema.Record(Schema.String, Schema.Unknown),
});

const Deployment = Schema.Struct({
  kind: Schema.Literal("Deployment"),
  metadata: Metadata,
  spec: Schema.Struct({ replicas: Schema.Finite }),
  status: Schema.optionalKey(
    Schema.Struct({ readyReplicas: Schema.optionalKey(Schema.Finite) })
  ),
});

const decodeSnapshot = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      items: Schema.Array(Schema.Union([NetworkPolicy, Deployment])),
      kind: Schema.Literal("List"),
    })
  )
);
const decodePolicy = Schema.decodeUnknownEffect(NetworkPolicy);
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// Rules, peers and ports are unordered, the API server fills in TCP, and it
// drops empty rule lists.
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value
      .map(canonical)
      .toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const entries = Object.entries(
    "port" in value ? { protocol: "TCP", ...value } : value
  );
  return Object.fromEntries(
    entries
      .filter(([, child]) => !(Array.isArray(child) && child.length === 0))
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => [key, canonical(child)])
  );
};

// The manifest is the only definition of the policies: the rendered base, so
// that a recovered object carries the same labels as an applied one.
const readExpected = Effect.fnUntraced(function* readExpected(path: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(path);
  const documents = yield* Effect.try({
    catch: () => new InvalidInput(),
    try: () =>
      parseAllDocuments(text).map((document) => {
        if (document.errors.length > 0) {
          throw new InvalidInput();
        }
        return document.toJS() as unknown;
      }),
  });
  const manifests = documents.filter(
    (document) =>
      (document as { kind?: unknown } | null)?.kind === "NetworkPolicy"
  );
  const policies = new Map<
    string,
    { manifest: unknown; spec: Readonly<Record<string, unknown>> }
  >();
  for (const manifest of manifests) {
    const { metadata, spec } = yield* decodePolicy(manifest);
    policies.set(metadata.name, { manifest, spec });
  }
  if (!dependencyPolicies.every((name) => policies.has(name))) {
    return yield* new InvalidInput();
  }
  return policies;
});

export const checkNetwork = Effect.fnUntraced(function* checkNetwork(
  expectedPath: string,
  livePath: string
) {
  const expected = yield* readExpected(expectedPath);
  const fs = yield* FileSystem.FileSystem;
  const { items } = yield* decodeSnapshot(yield* fs.readFileString(livePath));
  const live = new Map(
    items.flatMap((item) =>
      item.kind === "NetworkPolicy"
        ? [[item.metadata.name, item.spec] as const]
        : []
    )
  );
  const state = (name: string) => {
    const spec = live.get(name);
    if (spec === undefined) {
      return "missing";
    }
    return isDeepStrictEqual(
      canonical(spec),
      canonical(expected.get(name)?.spec)
    )
      ? "ok"
      : "incorrect";
  };
  const replicas = Object.fromEntries(
    workloads.map((name) => {
      const found = items.find(
        (item) => item.kind === "Deployment" && item.metadata.name === name
      );
      return [
        name,
        found?.kind === "Deployment"
          ? {
              desired: found.spec.replicas,
              ready: found.status?.readyReplicas ?? 0,
            }
          : null,
      ];
    })
  );
  const others = [...expected.keys()].filter(
    (name) => !(dependencyPolicies as readonly string[]).includes(name)
  );
  const report = {
    connectivity: "not_checked",
    dependency_policies: Object.fromEntries(
      dependencyPolicies.map((name) => [name, state(name)])
    ),
    other_gaps: {
      incorrect: others.filter((name) => state(name) === "incorrect"),
      missing: others.filter((name) => state(name) === "missing"),
      unexpected: [...live.keys()].filter((name) => !expected.has(name)),
    },
    server_to_db: state("server-to-db"),
    workloads: replicas,
  };
  const passed =
    dependencyPolicies.every((name) => state(name) === "ok") &&
    Object.values(replicas).every(
      (workload) =>
        workload !== null &&
        workload.desired > 0 &&
        workload.ready >= workload.desired
    );
  return { passed, report };
});

export const extractServerPolicy = Effect.fnUntraced(
  function* extractServerPolicy(expectedPath: string) {
    const expected = yield* readExpected(expectedPath);
    return expected.get("server-to-db")?.manifest;
  }
);

const invalid = <E, R>(program: Effect.Effect<void, E, R>) =>
  program.pipe(catchEffect(() => printStatus("invalid_input", 2)));

const command = Command.make("network-preflight").pipe(
  Command.withDescription(
    "Compare saved Photos policies and workloads with the rendered base, without contacting the cluster."
  ),
  Command.withSubcommands([
    Command.make(
      "check",
      {
        expected: Argument.String("rendered_base"),
        live: Argument.String("live_json"),
      },
      ({ expected, live }) =>
        invalid(
          checkNetwork(inputPath(expected), inputPath(live)).pipe(
            Effect.flatMap(({ passed, report }) =>
              encode(report).pipe(
                Effect.flatMap((json) => print(json, passed ? 0 : 1))
              )
            )
          )
        )
    ),
    Command.make(
      "server-to-db",
      { expected: Argument.String("rendered_base") },
      ({ expected }) =>
        invalid(
          extractServerPolicy(inputPath(expected)).pipe(
            Effect.flatMap(encode),
            Effect.flatMap((json) => print(json, 0))
          )
        )
    ),
  ])
);

if (isMain(import.meta.url, import.meta.main)) {
  run(command);
}
