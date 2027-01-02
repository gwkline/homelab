// The Event kind against a real in-process API server: the decoder's
// boundary, the registration, and the wire events with a bad object skipped
// and logged.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Endpoint } from "@homelab/k8s/endpoint";
import { Effect, Exit, FileSystem, Layer, Logger, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import { decodeEvent, eventSpec } from "../src/kinds/event.ts";
import { kindFor, registeredKinds } from "../src/registry.ts";
import { startFakeApi } from "./fake-api.ts";
import { watchWireKind } from "./wire-reconnect.ts";

// A core/v1 Event as the API sends it: the aggregated BackOff a kubelet
// reports, with its object reference, both observation times and the newer
// reportingComponent.
const backOffJson = (name: string) => ({
  count: 27,
  firstTimestamp: "2026-12-09T00:31:09Z",
  involvedObject: {
    kind: "Pod",
    name: "factory-worker-53-c4n8k",
    namespace: "sandbox",
    uid: "0d6f1a12-6f4e-4e0f-9d6e-2b0f1e2a3c4d",
  },
  lastTimestamp: "2026-12-09T01:12:44Z",
  message:
    "Back-off restarting failed container=worker pod=factory-worker-53-c4n8k_sandbox(0d6f1a12-6f4e-4e0f-9d6e-2b0f1e2a3c4d)",
  metadata: {
    creationTimestamp: "2026-12-09T00:31:09Z",
    name,
    namespace: "sandbox",
    resourceVersion: "1082542",
    uid: `uid-${name}`,
  },
  reason: "BackOff",
  reportingComponent: "kubelet",
  source: { component: "kubelet", host: "agent-1" },
  type: "Warning",
});

it.effect("a full Event decodes every domain field honestly", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeEvent(
      backOffJson("factory-worker-53-c4n8k.1830a1b2c3d4e5f6")
    );
    assert.deepEqual(decoded, {
      count: 27,
      created: "2026-12-09T00:31:09Z",
      firstSeen: "2026-12-09T00:31:09Z",
      involvedObject: {
        kind: "Pod",
        name: "factory-worker-53-c4n8k",
        namespace: "sandbox",
        uid: "0d6f1a12-6f4e-4e0f-9d6e-2b0f1e2a3c4d",
      },
      lastSeen: "2026-12-09T01:12:44Z",
      message:
        "Back-off restarting failed container=worker pod=factory-worker-53-c4n8k_sandbox(0d6f1a12-6f4e-4e0f-9d6e-2b0f1e2a3c4d)",
      name: "factory-worker-53-c4n8k.1830a1b2c3d4e5f6",
      namespace: "sandbox",
      reason: "BackOff",
      reportingComponent: "kubelet",
      type: "Warning",
    });
  })
);

it.effect(
  "the Event series count and last observed time win when present",
  () =>
    Effect.gen(function* () {
      const base = backOffJson("factory-worker-53-c4n8k.1830a1b2c3d4e5f6");
      const decoded = yield* decodeEvent({
        ...base,
        count: 27,
        eventTime: "2026-12-09T01:13:00Z",
        lastTimestamp: "2026-12-09T01:12:44Z",
        series: {
          count: 42,
          lastObservedTime: "2026-12-09T01:14:00Z",
        },
      });
      assert.equal(decoded.count, 42);
      assert.equal(decoded.lastSeen, "2026-12-09T01:14:00Z");
    })
);

it.effect(
  "an unaggregated, cluster-scoped Event keeps count absent and namespaces honest",
  () =>
    Effect.gen(function* () {
      const base = backOffJson("agent-2.1830a1b2c3d4e5f9");
      const decoded = yield* decodeEvent({
        ...base,
        // The controller reports the condition once: no count, no last time.
        count: undefined,
        firstTimestamp: "2026-12-08T23:41:02Z",
        involvedObject: { kind: "Node", name: "agent-2" },
        lastTimestamp: null,
        // The node controller's event about a cluster-scoped Node lives in
        // default while the object itself has no namespace.
        metadata: { ...base.metadata, namespace: "default" },
        // An older object carries only source.component.
        reportingComponent: undefined,
        source: { component: "node-controller" },
        type: "Normal",
      });
      assert.isFalse("count" in decoded);
      assert.equal(decoded.lastSeen, null);
      assert.equal(decoded.involvedObject.kind, "Node");
      assert.equal(decoded.involvedObject.namespace, null);
      assert.equal(decoded.involvedObject.uid, null);
      assert.equal(decoded.namespace, "default");
      assert.equal(decoded.reportingComponent, "node-controller");
    })
);

it.effect("an Event the API sends without a message still decodes", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeEvent({
      ...backOffJson("agent-1.1830a1b2c3d4e5fa"),
      message: undefined,
      reason: "Starting",
    });
    assert.equal(decoded.message, "");
  })
);

it.effect(
  "an unknown type, an impossible count or a non-Event object is a typed issue",
  () =>
    Effect.gen(function* () {
      const sample = backOffJson("factory-worker-53-c4n8k.1830a1b2c3d4e5f6");
      for (const bad of [-1, 1.5]) {
        const failure = yield* Effect.flip(
          decodeEvent({ ...sample, count: bad })
        );
        assert.equal(failure._tag, "KubernetesError");
        assert.equal(failure.kind, "decode");
      }
      const unknownType = yield* Effect.exit(
        decodeEvent({ ...sample, type: "Error" })
      );
      assert.isTrue(
        Exit.isFailure(unknownType),
        "a type outside Normal and Warning"
      );
      const malformed = yield* Effect.exit(
        decodeEvent({ metadata: { name: 7 } })
      );
      assert.isTrue(Exit.isFailure(malformed), "a non-Event object");
    })
);

it.effect("the event kind is registered for the generic watch", () =>
  Effect.sync(() => {
    assert.include(registeredKinds(), "events");
    assert.equal(kindFor("events")?.path, "/api/v1/events");
  })
);

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ metadata: { resourceVersion }, items });
const watchLine = (type: string, object: unknown): string =>
  JSON.stringify({ type, object });

// Not an Event: the watch and the snapshot must skip it and keep going.
const MALFORMED = { metadata: { name: 7 } };

const crashy = backOffJson("crashy.1823a1b2c3d4e5f6");
const builder = backOffJson("builder-7.1830a1b2c3d4e5f7");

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
        { body: listBody([crashy], "1"), status: 200 },
        { body: listBody([crashy], "1"), status: 200 },
        { body: listBody([crashy, builder, MALFORMED], "2"), status: 200 }
      );
      api.watches.push(
        [],
        [
          watchLine("ADDED", builder),
          watchLine("ADDED", MALFORMED),
          watchLine("MODIFIED", crashy),
          watchLine("DELETED", builder),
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
              watchWireKind(client, endpoint, eventSpec),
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
        ["crashy.1823a1b2c3d4e5f6", "builder-7.1830a1b2c3d4e5f7"]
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
