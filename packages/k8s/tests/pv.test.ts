// The PersistentVolume kind against a real in-process API server: the decoder
// boundary, the registration, and the wire events with a bad object skipped
// and logged while the watch re-lists after the connection closes.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Endpoint } from "@homelab/k8s/endpoint";
import { Effect, Exit, FileSystem, Layer, Logger, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import {
  decodePersistentVolume,
  persistentVolumeSpec,
} from "../src/kinds/pv.ts";
import { kindFor, registeredKinds } from "../src/registry.ts";
import { startFakeApi } from "./fake-api.ts";
import { watchWireKind } from "./wire-reconnect.ts";

const GIB = 1_073_741_824;

const volumeJson = (name: string, spec: Record<string, unknown>) => ({
  metadata: {
    creationTimestamp: "2026-11-19T18:24:07Z",
    name,
  },
  spec,
  status: { phase: "Bound" },
});

it.effect("a static SSD volume round-trips every domain field", () =>
  Effect.gen(function* () {
    const decoded = yield* decodePersistentVolume(
      volumeJson("work-t3code-data-ssd", {
        accessModes: ["ReadWriteOnce"],
        capacity: { storage: "60Gi" },
        claimRef: { name: "data-work-t3code-ssd", namespace: "work" },
        persistentVolumeReclaimPolicy: "Retain",
        storageClassName: "",
        volumeMode: "Filesystem",
      })
    );
    assert.equal(decoded.name, "work-t3code-data-ssd");
    assert.equal(decoded.created, "2026-11-19T18:24:07Z");
    assert.deepEqual(decoded.accessModes, ["ReadWriteOnce"]);
    assert.equal(decoded.capacityBytes, 60 * GIB);
    assert.deepEqual(decoded.claim, {
      name: "data-work-t3code-ssd",
      namespace: "work",
    });
    assert.equal(decoded.phase, "Bound");
    assert.equal(decoded.reclaimPolicy, "Retain");
    // An explicit empty class is the API's way of saying "no class"; the
    // domain's spelling for that is null.
    assert.isNull(decoded.storageClass);
    assert.equal(decoded.volumeMode, "Filesystem");
  })
);

it.effect("a dynamically provisioned volume keeps its class and Delete", () =>
  Effect.gen(function* () {
    const decoded = yield* decodePersistentVolume(
      volumeJson("pvc-panel-stats", {
        accessModes: ["ReadWriteOnce"],
        capacity: { storage: "1Gi" },
        claimRef: { name: "panel-stats", namespace: "agents" },
        persistentVolumeReclaimPolicy: "Delete",
        storageClassName: "local-path",
        volumeMode: "Filesystem",
      })
    );
    assert.equal(decoded.capacityBytes, GIB);
    assert.equal(decoded.reclaimPolicy, "Delete");
    assert.equal(decoded.storageClass, "local-path");
  })
);

it.effect(
  "omitted optional fields default, while an unbound volume has no claim",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodePersistentVolume({
        metadata: { creationTimestamp: "2026-12-01T10:00:00Z", name: "spare" },
        spec: {
          accessModes: ["ReadWriteOnce", "ReadWriteMany"],
          capacity: { storage: "5Gi" },
        },
        status: { phase: "Available" },
      });
      // The API defaults an omitted policy to Retain and an omitted mode to
      // Filesystem; both are real values, not missing readings.
      assert.equal(decoded.reclaimPolicy, "Retain");
      assert.equal(decoded.volumeMode, "Filesystem");
      assert.isNull(decoded.storageClass);
      assert.isNull(decoded.claim);
      assert.deepEqual(decoded.accessModes, ["ReadWriteOnce", "ReadWriteMany"]);
    })
);

it.effect(
  "an unknown literal, impossible capacity or non-volume is a typed issue",
  () =>
    Effect.gen(function* () {
      const bad = [
        volumeJson("x", {
          accessModes: ["ReadWrite"],
          capacity: { storage: "1Gi" },
        }),
        {
          ...volumeJson("x", { accessModes: [], capacity: { storage: "1Gi" } }),
          status: { phase: "Terminating" },
        },
        volumeJson("x", {
          accessModes: ["ReadWriteOnce"],
          capacity: { storage: "1Gi" },
          volumeMode: "Directory",
        }),
        volumeJson("x", {
          accessModes: ["ReadWriteOnce"],
          capacity: { storage: "1Gi" },
          persistentVolumeReclaimPolicy: "Archive",
        }),
      ];
      for (const [index, sample] of bad.entries()) {
        const exit = yield* Effect.exit(decodePersistentVolume(sample));
        assert.isTrue(Exit.isFailure(exit), `bad sample ${index}`);
      }

      // A malformed or missing size is an issue: the domain has no zero to
      // stand in for it and the page would draw a lie.
      for (const [index, capacity] of [
        { storage: "60GiB" },
        { storage: "-1Gi" },
        {},
      ].entries()) {
        const exit = yield* Effect.exit(
          decodePersistentVolume(
            volumeJson("x", { accessModes: ["ReadWriteOnce"], capacity })
          )
        );
        assert.isTrue(Exit.isFailure(exit), `bad capacity ${index}`);
      }

      const malformed = yield* Effect.exit(
        decodePersistentVolume({ metadata: { name: 7 } })
      );
      assert.isTrue(Exit.isFailure(malformed), "a non-volume object");
    })
);

it.effect(
  "the persistent volume kind is registered for the generic watch",
  () =>
    Effect.sync(() => {
      assert.include(registeredKinds(), "persistentvolumes");
      assert.equal(
        kindFor("persistentvolumes")?.path,
        "/api/v1/persistentvolumes"
      );
    })
);

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ metadata: { resourceVersion }, items });
const watchLine = (type: string, object: unknown): string =>
  JSON.stringify({ type, object });

// Not a PersistentVolume: the watch and the snapshot must skip it and go on.
const MALFORMED = { metadata: { name: 7 } };

const ssd = volumeJson("work-t3code-data-ssd", {
  accessModes: ["ReadWriteOnce"],
  capacity: { storage: "60Gi" },
  claimRef: { name: "data-work-t3code-ssd", namespace: "work" },
  persistentVolumeReclaimPolicy: "Retain",
  volumeMode: "Filesystem",
});
const provisioned = volumeJson("pvc-panel-stats", {
  accessModes: ["ReadWriteOnce"],
  capacity: { storage: "1Gi" },
  claimRef: { name: "panel-stats", namespace: "agents" },
  persistentVolumeReclaimPolicy: "Delete",
  storageClassName: "local-path",
  volumeMode: "Filesystem",
});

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
        { body: listBody([ssd], "1"), status: 200 },
        { body: listBody([ssd], "1"), status: 200 },
        { body: listBody([ssd, provisioned, MALFORMED], "2"), status: 200 }
      );
      api.watches.push(
        [],
        [
          watchLine("ADDED", provisioned),
          watchLine("ADDED", MALFORMED),
          watchLine("MODIFIED", ssd),
          watchLine("DELETED", provisioned),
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
              watchWireKind(client, endpoint, persistentVolumeSpec),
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
        ["work-t3code-data-ssd", "pvc-panel-stats"]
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
