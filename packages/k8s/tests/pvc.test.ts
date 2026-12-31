// The PersistentVolumeClaim kind against a real in-process API server: the
// decoder boundary, the registration, and the wire events with a bad object
// skipped and logged.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Endpoint } from "@homelab/k8s/endpoint";
import { Effect, Exit, FileSystem, Layer, Logger, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import { decodePvc, pvcSpec } from "../src/kinds/pvc.ts";
import { kindFor, registeredKinds } from "../src/registry.ts";
import { startFakeApi } from "./fake-api.ts";
import { watchWireKind } from "./wire-reconnect.ts";

const GIB = 1_073_741_824;

const pvcJson = (
  name: string,
  spec: Record<string, unknown>,
  status?: Record<string, unknown>
) => ({
  metadata: {
    creationTimestamp: "2026-11-19T18:24:07Z",
    name,
    namespace: "agents",
  },
  spec,
  ...(status === undefined ? {} : { status }),
});

it.effect("a bound claim decodes every domain field honestly", () =>
  Effect.gen(function* () {
    const decoded = yield* decodePvc({
      metadata: {
        creationTimestamp: "2026-11-18T04:13:02Z",
        name: "t3state-t3code-0",
        namespace: "agents",
      },
      spec: {
        accessModes: ["ReadWriteOnce", "ReadOnlyMany"],
        resources: {
          requests: { storage: "5Gi" },
          limits: { storage: "10Gi" },
        },
        storageClassName: "local-path",
        volumeMode: "Block",
        volumeName: "pvc-5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f",
      },
      status: {
        capacity: { storage: "10Gi" },
        phase: "Bound",
      },
    });
    assert.deepEqual(decoded, {
      accessModes: ["ReadWriteOnce", "ReadOnlyMany"],
      capacityBytes: 10 * GIB,
      created: "2026-11-18T04:13:02Z",
      name: "t3state-t3code-0",
      namespace: "agents",
      phase: "Bound",
      requestedBytes: 5 * GIB,
      storageClass: "local-path",
      volumeMode: "Block",
      volumeName: "pvc-5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f",
    });
  })
);

it.effect(
  "a pending claim leaves capacity and volume absent, and an empty class stays distinct",
  () =>
    Effect.gen(function* () {
      const pending = yield* decodePvc(
        pvcJson("email-classifier-state", {
          accessModes: ["ReadWriteOnce"],
          resources: { requests: { storage: "3Gi" } },
        })
      );
      assert.equal(pending.requestedBytes, 3 * GIB);
      assert.isUndefined(pending.phase);
      assert.isUndefined(pending.capacityBytes);
      assert.isUndefined(pending.volumeName);
      assert.isUndefined(pending.storageClass);
      assert.isUndefined(pending.volumeMode);
      assert.equal(
        Object.keys(pending).toSorted().join(","),
        "accessModes,created,name,namespace,requestedBytes"
      );

      // An explicitly empty class binds without one; it is a real reading,
      // not the same state as an omitted class that takes the cluster default.
      const explicit = yield* decodePvc(
        pvcJson("data-work-t3code-ssd", {
          accessModes: ["ReadWriteOnce"],
          resources: { requests: { storage: "60Gi" } },
          storageClassName: "",
        })
      );
      assert.equal(explicit.storageClass, "");

      // The controller observed the claim but the volume is not bound yet.
      const waiting = yield* decodePvc(
        pvcJson(
          "pg-backup",
          {
            accessModes: ["ReadWriteOnce"],
            resources: { requests: { storage: "5Gi" } },
          },
          { phase: "Pending" }
        )
      );
      assert.equal(waiting.phase, "Pending");
      assert.isUndefined(waiting.capacityBytes);
    })
);

it.effect(
  "an unknown literal, impossible size or non-PVC object is a typed issue",
  () =>
    Effect.gen(function* () {
      const good = {
        accessModes: ["ReadWriteOnce"],
        resources: { requests: { storage: "5Gi" } },
      };
      const badSpecs: readonly Record<string, unknown>[] = [
        { ...good, accessModes: [] },
        { ...good, accessModes: ["readwriteonce"] },
        { ...good, accessModes: ["ReadOnlyOnce"] },
        { ...good, volumeMode: "Raw" },
        { ...good, volumeMode: "filesystem" },
        { ...good, resources: { requests: { storage: "-1Gi" } } },
        { ...good, resources: { requests: { storage: "not-a-quantity" } } },
        { ...good, resources: {} },
      ];
      for (const spec of badSpecs) {
        const failure = yield* Effect.flip(
          decodePvc(pvcJson("panel-stats", spec))
        );
        assert.equal(failure._tag, "KubernetesError");
        assert.equal(failure.kind, "decode");
      }
      for (const phase of ["Terminating", "bound"]) {
        const failure = yield* Effect.flip(
          decodePvc(pvcJson("panel-stats", good, { phase }))
        );
        assert.equal(failure.kind, "decode");
      }
      const impossibleCapacity = yield* Effect.flip(
        decodePvc(
          pvcJson("panel-stats", good, {
            capacity: { storage: "-1Gi" },
            phase: "Bound",
          })
        )
      );
      assert.equal(impossibleCapacity.kind, "decode");

      const emptyName = yield* Effect.exit(
        decodePvc({
          metadata: {
            creationTimestamp: "2026-11-19T18:24:07Z",
            name: "",
            namespace: "agents",
          },
          spec: good,
        })
      );
      assert.isTrue(Exit.isFailure(emptyName), "an empty name");
      const malformed = yield* Effect.exit(
        decodePvc({ metadata: { name: 7 } })
      );
      assert.isTrue(Exit.isFailure(malformed), "a non-PVC object");
    })
);

it.effect("the pvc kind is registered for the generic watch", () =>
  Effect.sync(() => {
    assert.include(registeredKinds(), "persistentvolumeclaims");
    assert.equal(
      kindFor("persistentvolumeclaims")?.path,
      "/api/v1/persistentvolumeclaims"
    );
  })
);

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ metadata: { resourceVersion }, items });
const watchLine = (type: string, object: unknown): string =>
  JSON.stringify({ type, object });

// Not a PVC: the watch and the snapshot must skip it and keep going.
const MALFORMED = { metadata: { name: 7 } };
const panelStats = pvcJson(
  "panel-stats",
  {
    accessModes: ["ReadWriteOnce"],
    resources: { requests: { storage: "1Gi" } },
    storageClassName: "local-path",
    volumeName: "pvc-panel-stats",
  },
  { capacity: { storage: "1Gi" }, phase: "Bound" }
);
const t3code = pvcJson(
  "t3code",
  {
    accessModes: ["ReadWriteOnce"],
    resources: { requests: { storage: "20Gi" } },
    storageClassName: "local-path",
    volumeName: "pvc-t3code",
  },
  { capacity: { storage: "20Gi" }, phase: "Bound" }
);

it.live(
  "the watch carries add, modify, delete and resync, skipping a bad object",
  () => {
    const warnings: string[] = [];
    const collector = Logger.make(({ message }) => {
      warnings.push(String(message));
    });

    return Effect.gen(function* () {
      const api = yield* startFakeApi();
      // Each attempt is one list then one watch; list bodies sit at even slots.
      api.lists.push(
        { body: listBody([panelStats], "1"), status: 200 },
        { body: listBody([panelStats], "1"), status: 200 },
        { body: listBody([panelStats, t3code, MALFORMED], "2"), status: 200 }
      );
      api.watches.push(
        [],
        [
          watchLine("ADDED", t3code),
          watchLine("ADDED", MALFORMED),
          watchLine("MODIFIED", panelStats),
          watchLine("DELETED", t3code),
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
              watchWireKind(client, endpoint, pvcSpec),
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
        ["panel-stats", "t3code"]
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
