import { createServer } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Exit, FileSystem, Layer, Logger, Stream } from "effect";
import type { Scope } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import type { Endpoint } from "../src/endpoint.ts";
import { decodePod, podSpec } from "../src/kinds/pod.ts";
import { kindFor, registeredKinds } from "../src/registry.ts";
import { watchKind } from "../src/watch-kind.ts";

const runningContainer = {
  image: "ghcr.io/gwkline/homelab/t3code:latest",
  name: "t3code",
  resources: {
    limits: { memory: "24Gi" },
    requests: { cpu: "1", memory: "4Gi" },
  },
};
const waitingContainer = {
  image: "ghcr.io/gwkline/homelab/sidecar:latest",
  name: "sidecar",
};
const terminatedContainer = {
  image: "ghcr.io/gwkline/homelab/skills-sync:latest",
  name: "skills-sync",
};

const fullPod = {
  metadata: {
    creationTimestamp: "2026-12-08T09:11:30Z",
    name: "t3code-desktop-0",
    namespace: "agents",
    ownerReferences: [
      { controller: true, kind: "StatefulSet", name: "t3code-desktop" },
      { kind: "ConfigMap", name: "t3code-config" },
    ],
  },
  spec: {
    containers: [runningContainer, waitingContainer],
    initContainers: [terminatedContainer],
    nodeName: "server",
  },
  status: {
    containerStatuses: [
      {
        name: "t3code",
        ready: true,
        restartCount: 2,
        state: { running: { startedAt: "2026-12-08T09:12:04Z" } },
      },
      {
        name: "sidecar",
        ready: false,
        restartCount: 4,
        state: { waiting: { reason: "CrashLoopBackOff" } },
      },
    ],
    initContainerStatuses: [
      {
        name: "skills-sync",
        ready: false,
        restartCount: 0,
        state: { terminated: { exitCode: 0, reason: "Completed" } },
      },
    ],
    phase: "Running",
    qosClass: "Burstable",
  },
};

it.effect("a full pod decodes every domain field honestly", () =>
  Effect.gen(function* () {
    const pod = yield* decodePod(fullPod);
    assert.equal(pod.created, "2026-12-08T09:11:30Z");
    assert.equal(pod.name, "t3code-desktop-0");
    assert.equal(pod.namespace, "agents");
    assert.equal(pod.nodeName, "server");
    assert.equal(pod.phase, "Running");
    assert.equal(pod.qosClass, "Burstable");
    assert.deepEqual(pod.owners, [
      { controller: true, kind: "StatefulSet", name: "t3code-desktop" },
      { controller: false, kind: "ConfigMap", name: "t3code-config" },
    ]);
    const [running, waiting] = pod.containers;
    assert.equal(running?.image, "ghcr.io/gwkline/homelab/t3code:latest");
    assert.equal(running?.ready, true);
    assert.equal(running?.restarts, 2);
    assert.deepEqual(running?.state, {
      _tag: "Running",
      startedAt: "2026-12-08T09:12:04Z",
    });
    assert.deepEqual(running?.resources, {
      limits: { cpuCores: null, memoryBytes: 25_769_803_776 },
      requests: { cpuCores: 1, memoryBytes: 4_294_967_296 },
    });
    assert.deepEqual(waiting?.state, {
      _tag: "Waiting",
      message: null,
      reason: "CrashLoopBackOff",
    });
    const [init] = pod.initContainers;
    assert.deepEqual([init?.name, init?.ready], ["skills-sync", false]);
    assert.deepEqual(init?.state, {
      _tag: "Terminated",
      exitCode: 0,
      finishedAt: null,
      reason: "Completed",
      startedAt: null,
    });
  })
);

it.effect("an unscheduled pod keeps every absence absent", () =>
  Effect.gen(function* () {
    const pod = yield* decodePod({
      metadata: {
        creationTimestamp: "2026-12-08T05:59:50Z",
        name: "pending-x",
        namespace: "sandbox",
      },
      spec: { containers: [{ image: "worker:latest", name: "worker" }] },
    });
    assert.equal(pod.nodeName, null);
    assert.equal(pod.qosClass, null);
    assert.equal(pod.phase, "Unknown");
    assert.deepEqual(pod.owners, []);
    assert.equal(pod.containers[0]?.state, null);
  })
);

it.effect(
  "an out-of-set phase and an impossible quantity are typed failures",
  () =>
    Effect.gen(function* () {
      const phase = yield* Effect.exit(
        decodePod({
          ...fullPod,
          status: { ...fullPod.status, phase: "Evicted" },
        })
      );
      const quantity = yield* Effect.exit(
        decodePod({
          ...fullPod,
          spec: {
            containers: [
              {
                image: "panel:latest",
                name: "panel",
                resources: { requests: { cpu: "half" } },
              },
            ],
          },
        })
      );
      assert.isTrue(Exit.isFailure(phase));
      assert.isTrue(Exit.isFailure(quantity));
    })
);

it.effect("the pod kind is registered for the generic watch", () =>
  Effect.sync(() => {
    assert.include(registeredKinds(), "pods");
    assert.equal(kindFor("pods")?.path, "/api/v1/pods");
  })
);

const wire = (
  name: string,
  namespace: string,
  nodeName: string,
  created: string
) => ({
  metadata: { creationTimestamp: created, name, namespace },
  spec: { containers: [{ image: `${name}:latest`, name }], nodeName },
  status: { phase: "Running" },
});

const panel = wire("panel", "agents", "server", "2026-11-02T09:00:00Z");
const worker = wire("worker-x", "sandbox", "agent-2", "2026-12-01T08:00:00Z");

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ metadata: { resourceVersion }, items });

const watchLine = (type: string, object: unknown): string =>
  JSON.stringify({ type, object });

const startFixtureApi = (
  lists: readonly string[],
  watches: readonly (readonly string[])[]
): Effect.Effect<number, never, Scope.Scope> =>
  Effect.suspend(() => {
    let listAt = 0;
    let watchAt = 0;
    const server = createServer((request, response) => {
      const watching = (request.url ?? "").includes("watch=true");
      const lines = watching
        ? (watches[Math.min(watchAt, watches.length - 1)] ?? [])
        : [lists[Math.min(listAt, lists.length - 1)] ?? "{}"];
      if (watching) {
        watchAt += 1;
      } else {
        listAt += 1;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(`${lines.join("\n")}\n`);
    });
    return Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<number>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              resolve(
                typeof address === "object" && address !== null
                  ? address.port
                  : 0
              );
            });
          })
      ),
      () =>
        Effect.promise(
          () => new Promise<void>((done) => server.close(() => done()))
        )
    );
  });

it.live(
  "the pod watch skips a bad object, logs it, and carries add, modify, delete and resync",
  () => {
    const warnings: string[] = [];
    const collector = Logger.make(({ message }) => {
      warnings.push(String(message));
    });

    return Effect.gen(function* () {
      const port = yield* startFixtureApi(
        [listBody([panel], "1"), listBody([panel, worker], "2")],
        [
          [
            watchLine("ADDED", worker),
            // Not a pod: the watch must skip it and still deliver the next.
            watchLine("ADDED", { metadata: { name: 7 } }),
            watchLine("MODIFIED", panel),
            watchLine("DELETED", worker),
          ],
          [],
        ]
      );
      const endpoint: Endpoint = {
        base: `http://127.0.0.1:${port}`,
        mode: "override",
        staticToken: "",
        tokenFile: null,
      };
      const client = yield* HttpClient.HttpClient;
      const fs = yield* FileSystem.FileSystem;
      const events = yield* Stream.runCollect(
        Stream.take(
          Stream.provideService(
            watchKind(client, endpoint, podSpec),
            FileSystem.FileSystem,
            fs
          ),
          5
        )
      );
      const collected = [...events];
      assert.deepEqual(
        collected.map((event) => event.type),
        ["SYNC", "ADDED", "MODIFIED", "DELETED", "SYNC"]
      );
      const resync = collected.at(-1);
      assert.deepEqual(
        resync?.type === "SYNC" ? resync.values.map((pod) => pod.name) : [],
        ["panel", "worker-x"]
      );
      assert.isTrue(
        warnings.some((line) => line.includes("skipping an undecodable object"))
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          FetchHttpClient.layer,
          NodeFileSystem.layer,
          Logger.layer([collector])
        )
      )
    );
  },
  15_000
);
