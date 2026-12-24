// The ReplicaSet kind against a real in-process API server: the decoder's
// boundary, the registration the generic watch reads, and the wire events
// (add, modify, delete, and a fresh SYNC after the watch closes) with a
// malformed object skipped and logged instead of ending the watch.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Endpoint } from "@homelab/k8s/endpoint";
import { Effect, Exit, FileSystem, Layer, Logger, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import { decodeReplicaSet, replicaSetSpec } from "../src/kinds/replicaset.ts";
import { kindFor, registeredKinds } from "../src/registry.ts";
import { startFakeApi } from "./fake-api.ts";
import { watchWireKind } from "./wire-reconnect.ts";

// A ReplicaSet as the API sends it: a controlling Deployment owner, the
// generated selector, the pod template's image, and the healthy counters.
const replicaSetJson = (owner: string, hash: string) => ({
  metadata: {
    creationTimestamp: "2026-12-08T22:41:12Z",
    name: `${owner}-${hash}`,
    namespace: "agents",
    ownerReferences: [
      { controller: false, kind: "ConfigMap", name: `${owner}-config` },
      { controller: true, kind: "Deployment", name: owner },
    ],
  },
  spec: {
    replicas: 1,
    selector: {
      matchLabels: { app: owner, "pod-template-hash": hash },
    },
    template: {
      spec: {
        containers: [
          { image: `ghcr.io/gwkline/homelab/${owner}:latest`, name: owner },
        ],
      },
    },
  },
  status: {
    availableReplicas: 1,
    conditions: [],
    fullyLabeledReplicas: 1,
    readyReplicas: 1,
  },
});

it.effect("a full ReplicaSet decodes every domain field honestly", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeReplicaSet({
      metadata: {
        creationTimestamp: "2026-12-08T22:41:12Z",
        name: "console-7d9c8f6b5",
        namespace: "agents",
        ownerReferences: [
          { controller: false, kind: "ConfigMap", name: "panel-config" },
          { controller: true, kind: "Deployment", name: "console" },
        ],
      },
      spec: {
        replicas: 2,
        selector: {
          matchExpressions: [
            { key: "app", operator: "In", values: ["console"] },
            { key: "tier", operator: "Exists" },
          ],
          matchLabels: { app: "console", "pod-template-hash": "7d9c8f6b5" },
        },
        template: {
          spec: {
            containers: [
              {
                image: "ghcr.io/gwkline/homelab/console:latest",
                name: "console",
              },
              {
                image: "ghcr.io/gwkline/homelab/sidecar:latest",
                name: "sidecar",
              },
            ],
          },
        },
      },
      status: {
        availableReplicas: 2,
        // The condition's message, reason and timestamps are not part of the
        // domain shape; the boundary strips them rather than leaking them.
        conditions: [
          {
            lastTransitionTime: "2026-12-08T22:41:12Z",
            message: "the pods could not be created",
            reason: "FailedCreate",
            status: "True",
            type: "ReplicaFailure",
          },
        ],
        fullyLabeledReplicas: 2,
        readyReplicas: 2,
      },
    });
    assert.equal(decoded.name, "console-7d9c8f6b5");
    assert.equal(decoded.namespace, "agents");
    assert.equal(decoded.created, "2026-12-08T22:41:12Z");
    assert.equal(decoded.owner, "console");
    assert.equal(decoded.desiredReplicas, 2);
    assert.equal(decoded.availableReplicas, 2);
    assert.equal(decoded.fullyLabeledReplicas, 2);
    assert.equal(decoded.readyReplicas, 2);
    assert.deepEqual(decoded.images, [
      "ghcr.io/gwkline/homelab/console:latest",
      "ghcr.io/gwkline/homelab/sidecar:latest",
    ]);
    assert.deepEqual(decoded.conditions, [
      { status: "True", type: "ReplicaFailure" },
    ]);
    assert.deepEqual(decoded.selector, {
      matchExpressions: [
        { key: "app", operator: "In", values: ["console"] },
        { key: "tier", operator: "Exists", values: [] },
      ],
      matchLabels: { app: "console", "pod-template-hash": "7d9c8f6b5" },
    });
  })
);

it.effect(
  "an absent counter and a hand-made ReplicaSet stay absent and null",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodeReplicaSet({
        metadata: {
          creationTimestamp: "2026-12-08T22:41:12Z",
          name: "manual",
          namespace: "sandbox",
        },
        spec: {
          replicas: 0,
          selector: { matchLabels: {} },
          template: { spec: { containers: [{ image: "busybox:1.36" }] } },
        },
      });
      assert.equal(decoded.owner, null);
      assert.equal(decoded.desiredReplicas, 0);
      assert.deepEqual(decoded.conditions, []);
      assert.deepEqual(decoded.selector, {
        matchExpressions: [],
        matchLabels: {},
      });
      assert.notProperty(decoded, "availableReplicas");
      assert.notProperty(decoded, "fullyLabeledReplicas");
      assert.notProperty(decoded, "readyReplicas");
    })
);

it.effect("an impossible count or an unknown literal is a typed issue", () =>
  Effect.gen(function* () {
    const sample = replicaSetJson("console", "7d9c8f6b5");
    for (const bad of [-1, 1.5]) {
      const failure = yield* Effect.flip(
        decodeReplicaSet({
          ...sample,
          status: { ...sample.status, readyReplicas: bad },
        })
      );
      assert.equal(failure._tag, "KubernetesError");
      assert.equal(failure.kind, "decode");
    }
    const condition = yield* Effect.exit(
      decodeReplicaSet({
        ...sample,
        status: {
          ...sample.status,
          conditions: [{ status: "True", type: "Progressing" }],
        },
      })
    );
    assert.isTrue(Exit.isFailure(condition), "an unknown condition type");
    const operator = yield* Effect.exit(
      decodeReplicaSet({
        ...sample,
        spec: {
          ...sample.spec,
          selector: {
            matchExpressions: [{ key: "app", operator: "Equals", values: [] }],
            matchLabels: {},
          },
        },
      })
    );
    assert.isTrue(Exit.isFailure(operator), "an unknown selector operator");
    const malformed = yield* Effect.exit(
      decodeReplicaSet({ metadata: { name: 7 } })
    );
    assert.isTrue(Exit.isFailure(malformed), "a non-ReplicaSet object");
  })
);

it.effect("the replicaset kind is registered for the generic watch", () =>
  Effect.sync(() => {
    assert.include(registeredKinds(), "replicasets");
    assert.equal(kindFor("replicasets")?.path, "/apis/apps/v1/replicasets");
  })
);

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ metadata: { resourceVersion }, items });

const watchLine = (type: string, object: unknown): string =>
  JSON.stringify({ type, object });

// Not a ReplicaSet: the watch and the snapshot must skip it and keep going.
const MALFORMED = { metadata: { name: 7 } };

const console = replicaSetJson("console", "7d9c8f6b5");
const worker = replicaSetJson("knowledge-retrieval", "6b9d4c8f7");

it.live(
  "the watch carries add, modify, delete and resync, skipping a bad object",
  () => {
    const warnings: string[] = [];
    const collector = Logger.make(({ message }) => {
      warnings.push(String(message));
    });

    return Effect.gen(function* () {
      const api = yield* startFakeApi();
      // Each attempt is one list then one watch, and the shared helper keys
      // its script by connection index: list bodies sit at even slots and
      // watch groups at odd ones.
      api.lists.push(
        { body: listBody([console], "1"), status: 200 },
        { body: listBody([console], "1"), status: 200 },
        { body: listBody([console, worker, MALFORMED], "2"), status: 200 }
      );
      api.watches.push(
        [],
        [
          watchLine("ADDED", worker),
          watchLine("ADDED", MALFORMED),
          watchLine("MODIFIED", console),
          watchLine("DELETED", worker),
        ],
        [],
        []
      );
      const endpoint: Endpoint = {
        base: `http://127.0.0.1:${api.port}`,
        mode: "override",
        staticToken: "",
        tokenFile: null,
      };
      const client = yield* HttpClient.HttpClient;
      const fs = yield* FileSystem.FileSystem;
      const events = yield* Effect.withLogger(
        Stream.runCollect(
          Stream.take(
            Stream.provideService(
              watchWireKind(client, endpoint, replicaSetSpec),
              FileSystem.FileSystem,
              fs
            ),
            5
          )
        ),
        collector
      );
      const collected = [...events];
      assert.deepEqual(
        collected.map((event) => event.type),
        ["SYNC", "ADDED", "MODIFIED", "DELETED", "SYNC"]
      );
      const resync = collected.at(-1);
      assert.deepEqual(
        resync?.type === "SYNC" ? resync.values.map((value) => value.name) : [],
        ["console-7d9c8f6b5", "knowledge-retrieval-6b9d4c8f7"]
      );
      assert.isTrue(
        warnings.some((line) => line.includes("skipping an undecodable object"))
      );
      yield* api.close;
    }).pipe(
      Effect.provide(
        Layer.mergeAll(FetchHttpClient.layer, NodeFileSystem.layer)
      )
    );
  },
  15_000
);
