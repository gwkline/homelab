// The Deployment kind: decoder honesty against the domain schema and the
// watch the registry serves — add, modify, delete, resync — with a
// malformed object skipped and logged. The fake server speaks real sockets.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import { KubernetesLive } from "@homelab/k8s/live";
import type { Scope } from "effect";
import {
  Cause,
  ConfigProvider,
  Effect,
  Exit,
  Layer,
  Logger,
  Stream,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { assert } from "vitest";

import { KubernetesError } from "../src/errors.ts";
import {
  decodeDeploymentJson,
  deploymentSpec,
} from "../src/kinds/deployment.ts";
import { kindFor, registeredKinds } from "../src/registry.ts";

const TOKEN_FILE = "/tmp/k8s-deployment-test-token";

// A Deployment as the API sends it, with every field the projection reads.
const deployment = (name: string, generation: number) => ({
  metadata: {
    creationTimestamp: "2026-11-19T18:24:07Z",
    generation,
    name,
    namespace: "agents",
  },
  spec: {
    replicas: 1,
    strategy: { type: "RollingUpdate" },
    template: {
      spec: {
        containers: [{ image: `ghcr.io/gwkline/homelab/${name}:latest` }],
      },
    },
  },
  status: {
    availableReplicas: 1,
    conditions: [
      {
        message: "Deployment has minimum availability.",
        reason: "MinimumReplicasAvailable",
        status: "True",
        type: "Available",
      },
    ],
    observedGeneration: generation,
    readyReplicas: 1,
    updatedReplicas: 1,
  },
});

const listBody = (objects: readonly unknown[], resourceVersion: string) =>
  JSON.stringify({ items: objects, metadata: { resourceVersion } });

const watchLine = (type: string, object: unknown) =>
  JSON.stringify({ object, type });

interface FakeApi {
  readonly base: string;
  readonly close: Effect.Effect<void>;
}

// A scripted API server: list answers and watch groups in order, the last
// repeated, so the first attempt serves the snapshot and live events and
// the reconnect serves the resync.
const startApi = (
  lists: readonly string[],
  watches: readonly (readonly string[])[]
): Effect.Effect<FakeApi, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<FakeApi>((resolve, reject) => {
          let listsServed = 0;
          let watchesServed = 0;
          const server: Server = createServer((request, response) => {
            const url = request.url ?? "";
            if (!url.includes("watch=true")) {
              const body =
                lists[Math.min(listsServed, lists.length - 1)] ?? "{}";
              listsServed += 1;
              response.writeHead(200, { "content-type": "application/json" });
              response.end(body);
              return;
            }
            const lines =
              watches[Math.min(watchesServed, watches.length - 1)] ?? [];
            watchesServed += 1;
            response.writeHead(200, { "content-type": "application/json" });
            for (const line of lines) {
              response.write(`${line}\n`);
            }
            response.end();
          });
          server.once("error", reject);
          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (typeof address !== "object" || address === null) {
              reject(new Error("the fake server bound no port"));
              return;
            }
            resolve({
              base: `http://127.0.0.1:${address.port}`,
              close: Effect.promise(
                () => new Promise<void>((done) => server.close(() => done()))
              ),
            });
          });
        })
    ),
    (api) => api.close
  );

const session = (base: string) =>
  KubernetesLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        FetchHttpClient.layer,
        NodeFileSystem.layer,
        Layer.succeed(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({
            K8S_TOKEN_FILE: TOKEN_FILE,
            PANEL_K8S_BASE: base,
          })
        )
      )
    )
  );

it.live(
  "the watch carries add, modify, delete and resync, and skips a bad object",
  () =>
    Effect.gen(function* () {
      writeFileSync(TOKEN_FILE, "token-one");
      const api = yield* startApi(
        [
          listBody([deployment("panel", 42), deployment("grafana", 6)], "1"),
          listBody(
            [deployment("panel", 42), deployment("knowledge-retrieval", 18)],
            "2"
          ),
        ],
        [
          [
            watchLine("ADDED", deployment("knowledge-retrieval", 18)),
            // Not a Deployment: the watch must log it and carry on.
            watchLine("ADDED", { metadata: { name: 4 } }),
            watchLine("MODIFIED", deployment("panel", 43)),
            watchLine("DELETED", deployment("grafana", 6)),
          ],
          [],
        ]
      );
      const logs: string[] = [];
      const collector = Logger.make((options) => {
        logs.push(String(options.message));
      });
      const run = Effect.flatMap(Kubernetes, (kubernetes) =>
        Stream.runCollect(Stream.take(kubernetes.watchKind(deploymentSpec), 5))
      );
      const events = yield* run.pipe(
        Effect.provide(session(api.base)),
        Effect.withLogger(collector)
      );
      const collected = [...events];
      assert.deepEqual(
        collected.map((event) => event.type),
        ["SYNC", "ADDED", "MODIFIED", "DELETED", "SYNC"]
      );
      assert.deepEqual(
        collected.map((event) =>
          event.type === "SYNC"
            ? event.values.map((value) => value.name)
            : event.value.name
        ),
        [
          ["panel", "grafana"],
          "knowledge-retrieval",
          "panel",
          "grafana",
          ["panel", "knowledge-retrieval"],
        ]
      );
      assert.isTrue(
        logs.some((line) => line.includes("skipping an undecodable object")),
        "the malformed object is logged"
      );
      assert.equal(deploymentSpec.name, "deployments");
      assert.equal(deploymentSpec.path, "/apis/apps/v1/deployments");
      assert.equal(kindFor("deployments"), deploymentSpec);
      assert.isTrue(registeredKinds().includes("deployments"));
    })
);

it.effect("decodes every domain field from a full object", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeDeploymentJson(deployment("panel", 42));
    assert.deepEqual(decoded.availableReplicas, 1);
    assert.deepEqual(decoded.conditions, [
      {
        message: "Deployment has minimum availability.",
        reason: "MinimumReplicasAvailable",
        status: "True",
        type: "Available",
      },
    ]);
    assert.deepEqual(decoded.created, "2026-11-19T18:24:07Z");
    assert.deepEqual(decoded.desiredReplicas, 1);
    assert.deepEqual(decoded.generation, 42);
    assert.deepEqual(decoded.images, ["ghcr.io/gwkline/homelab/panel:latest"]);
    assert.deepEqual(decoded.name, "panel");
    assert.deepEqual(decoded.namespace, "agents");
    assert.deepEqual(decoded.observedGeneration, 42);
    assert.deepEqual(decoded.readyReplicas, 1);
    assert.deepEqual(decoded.strategy, "RollingUpdate");
    assert.deepEqual(decoded.updatedReplicas, 1);
    assert.isFalse("unavailableReplicas" in decoded);
  })
);

it.effect("an omitted count is absent, never invented as zero", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeDeploymentJson({
      metadata: {
        creationTimestamp: "2026-11-19T18:24:07Z",
        generation: 3,
        name: "fresh",
        namespace: "agents",
      },
      spec: {
        template: { spec: { containers: [{ image: "busybox:1.36" }] } },
      },
      status: { conditions: [] },
    });
    assert.isFalse("availableReplicas" in decoded);
    assert.isFalse("readyReplicas" in decoded);
    assert.isFalse("observedGeneration" in decoded);
    assert.isFalse("unavailableReplicas" in decoded);
    assert.isFalse("updatedReplicas" in decoded);
    assert.deepEqual(decoded.desiredReplicas, 1);
    assert.deepEqual(decoded.strategy, "RollingUpdate");
  })
);

it.effect("an impossible count or an unknown literal is an issue", () =>
  Effect.gen(function* () {
    const sample = deployment("panel", 42);
    for (const bad of [-1, 1.5]) {
      const exit = yield* Effect.exit(
        decodeDeploymentJson({
          ...sample,
          status: { ...sample.status, readyReplicas: bad },
        })
      );
      assert.isTrue(Exit.isFailure(exit), `readyReplicas ${bad}`);
    }
    const strategy = yield* Effect.exit(
      decodeDeploymentJson({
        ...sample,
        spec: { ...sample.spec, strategy: { type: "BlueGreen" } },
      })
    );
    assert.isTrue(Exit.isFailure(strategy), "an unknown strategy");
    const condition = yield* Effect.exit(
      decodeDeploymentJson({
        ...sample,
        status: {
          ...sample.status,
          conditions: [{ status: "True", type: "Stalled" }],
        },
      })
    );
    assert.isTrue(Exit.isFailure(condition), "an unknown condition type");
    const malformed = yield* Effect.exit(
      decodeDeploymentJson({ metadata: { name: 4 } })
    );
    assert.isTrue(Exit.isFailure(malformed));
    const error = Exit.isFailure(malformed)
      ? Cause.squash(malformed.cause)
      : null;
    assert.isTrue(error instanceof KubernetesError);
  })
);
