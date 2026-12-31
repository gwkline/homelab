// How the shared watch folds a WatchList's initial events, over a response
// the test writes line by line under the test clock.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import {
  ConfigProvider,
  Effect,
  Fiber,
  Layer,
  Queue,
  Schema,
  Stream,
} from "effect";
import type { Cause } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import type { KubernetesError } from "../src/errors.ts";
import { initialSnapshot } from "../src/initial-events.ts";
import { namespaceSpec } from "../src/kinds/namespace.ts";
import { Kubernetes } from "../src/kubernetes.ts";
import { KubernetesLive } from "../src/live.ts";
import type { WatchItem } from "../src/watch-event.ts";

const lineJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const change = (type: string, name: string | undefined, uid = name) => ({
  object: {
    metadata: { creationTimestamp: "2026-01-01T00:00:00Z", name, uid },
    status: { phase: "Active" },
  },
  type,
});
const end = {
  object: {
    metadata: {
      annotations: { "k8s.io/initial-events-end": "true" },
      resourceVersion: "1",
    },
  },
  type: "BOOKMARK",
};

// Lets the socketless response reach its reader before time moves.
const delivered = Effect.promise(
  () => new Promise((resolve) => setImmediate(resolve))
);

const watch = Effect.gen(function* () {
  const body = new TransformStream<Uint8Array, Uint8Array>();
  const writer = body.writable.getWriter();
  const statuses: string[] = [];
  const first = yield* Effect.flatMap(Kubernetes, (kubernetes) =>
    kubernetes
      .watchKind(namespaceSpec, {
        onStatus: (status) =>
          Effect.sync(() => {
            statuses.push(status._tag);
          }),
      })
      .pipe(Stream.runHead)
  ).pipe(
    Effect.provide(
      KubernetesLive.pipe(
        Layer.provide([
          FetchHttpClient.layer,
          NodeFileSystem.layer,
          ConfigProvider.layer(
            ConfigProvider.fromEnvRecord({
              CONSOLE_K8S_BASE: "http://fixture",
              CONSOLE_K8S_TOKEN: "synthetic",
            })
          ),
        ])
      )
    ),
    Effect.provideService(FetchHttpClient.Fetch, () =>
      Promise.resolve(new Response(body.readable))
    ),
    Effect.forkScoped
  );
  const send = (line: unknown) =>
    Effect.andThen(
      Effect.sync(() => {
        void writer.write(new TextEncoder().encode(`${lineJson(line)}\n`));
      }),
      delivered
    );
  return { first, send, statuses };
});

const names = (event: unknown) =>
  Schema.decodeUnknownEffect(
    Schema.Struct({
      value: Schema.Struct({
        type: Schema.Literals(["SYNC"]),
        values: Schema.Array(Schema.Struct({ name: Schema.String })),
      }),
    })
  )(event).pipe(
    Effect.map(({ value }) => value.values.map(({ name }) => name))
  );

it.effect("a snapshot that keeps progressing outlasts ten seconds", () =>
  Effect.gen(function* () {
    const { first, send, statuses } = yield* watch;
    const sent = Array.from({ length: 12 }, (_, index) => `ns-${index}`);
    for (const name of sent) {
      yield* send(change("ADDED", name));
      yield* TestClock.adjust("1 second");
    }
    assert.deepEqual(statuses, []);
    yield* send(end);
    assert.deepEqual(yield* names(yield* Fiber.join(first)), sent);
  })
);

it.effect("a snapshot that stops progressing for ten seconds is dropped", () =>
  Effect.gen(function* () {
    const { send, statuses } = yield* watch;
    yield* send(change("ADDED", "ns"));
    yield* TestClock.adjust("10 seconds");
    yield* delivered;
    assert.deepEqual(statuses, ["reconnecting"]);
  })
);

it.effect("a delete during the initial events must prove which object", () =>
  Effect.gen(function* () {
    const { first, send } = yield* watch;
    yield* send(change("ADDED", "gone"));
    yield* send(change("ADDED", "kept"));
    yield* send(change("DELETED", "gone"));
    yield* send(change("DELETED", "kept", "another"));
    yield* send(end);
    assert.deepEqual(yield* names(yield* Fiber.join(first)), ["kept"]);
  })
);

it.effect("a change that names no object publishes no snapshot", () =>
  Effect.gen(function* () {
    const items = yield* Queue.unbounded<
      WatchItem<string>,
      KubernetesError | Cause.Done
    >();
    yield* Queue.offerAll(items, [
      { ref: { uid: "a" }, type: "MODIFIED", value: "unreadable" },
      { type: "INITIAL_END" },
    ]);
    const error = yield* Effect.flip(
      initialSnapshot(items, "/fixture", "10 seconds")
    );
    assert.include(error.message, "names no object");
  })
);
