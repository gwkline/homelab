import { writeFileSync } from "node:fs";

import { it } from "@effect/vitest";
import {
  clusterSecretStoreSpec,
  externalSecretSpec,
} from "@homelab/k8s/kinds/external-secrets";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import { Effect, Stream } from "effect";
import { assert } from "vitest";

import { isolatedTokenFile, session, startFakeApi } from "./fake-api.ts";

it.effect(
  "projects only sync metadata and never carries provider messages or values",
  () =>
    Effect.gen(function* () {
      const metadata = { name: "demo", namespace: "agents", uid: "demo-uid" };
      const sensitive = "synthetic-private-content";
      const decoded = yield* externalSecretSpec.decode({
        metadata: { ...metadata, annotations: { example: sensitive } },
        spec: {
          refreshInterval: "40m",
          secretStoreRef: { kind: "ClusterSecretStore", name: "onepassword" },
          target: { template: { data: { example: sensitive } } },
        },
        status: {
          conditions: [
            {
              message: sensitive,
              reason: "SecretSyncedError",
              status: "False",
              type: "Ready",
            },
          ],
          refreshTime: "2026-12-01T00:00:00Z",
        },
      });
      assert.deepEqual(decoded, {
        ...metadata,
        condition: "failed",
        lastSync: "2026-12-01T00:00:00.000Z",
        reason: "SecretSyncedError",
        refreshInterval: "40m",
        refreshPolicy: "Periodic",
        store: { kind: "ClusterSecretStore", name: "onepassword" },
      });
      const pending = yield* externalSecretSpec.decode({ metadata });
      assert.equal(pending.condition, "unknown");
      assert.isNull(pending.lastSync);
      const store = yield* clusterSecretStoreSpec.decode({
        metadata: { name: "onepassword" },
        spec: { provider: { token: sensitive } },
        status: {
          conditions: [
            {
              message: sensitive,
              reason: sensitive,
              status: "False",
              type: "Ready",
            },
          ],
        },
      });
      assert.deepEqual(store, {
        condition: "failed",
        name: "onepassword",
        reason: null,
      });
    })
);

const storeList = (ready: string) =>
  JSON.stringify({
    items: [
      {
        metadata: { name: "onepassword" },
        status: { conditions: [{ status: ready, type: "Ready" }] },
      },
    ],
    metadata: { resourceVersion: "1" },
  });

it.live("reads store updates without opening a Kubernetes watch", () =>
  Effect.gen(function* () {
    const api = yield* startFakeApi();
    const tokenFile = yield* isolatedTokenFile();
    writeFileSync(tokenFile, "fixture");
    api.lists.push(
      { body: storeList("True"), status: 200 },
      { body: storeList("False"), status: 200 }
    );
    const kubernetes = yield* Effect.provide(
      Kubernetes,
      session(api, tokenFile)
    );
    const results = yield* kubernetes
      .watchKind({ ...clusterSecretStoreSpec, pollInterval: "10 millis" })
      .pipe(Stream.take(2), Stream.runCollect);
    assert.deepEqual(results, [
      {
        type: "SYNC",
        values: [{ condition: "ready", name: "onepassword", reason: null }],
      },
      {
        type: "SYNC",
        values: [{ condition: "failed", name: "onepassword", reason: null }],
      },
    ]);
  })
);
