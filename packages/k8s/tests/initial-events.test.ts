// How the shared watch folds a WatchList's initial events, over a response
// the test writes line by line under the test clock.
import { it } from "@effect/vitest";
import { Effect, Option, Queue, Schema } from "effect";
import type { Cause } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import type { KubernetesError } from "../src/errors.ts";
import { noIdentities } from "../src/identities.ts";
import { initialSnapshot } from "../src/initial-events.ts";
import { namespaceSpec } from "../src/kinds/namespace.ts";
import type { WatchItem } from "../src/watch-event.ts";
import { delivered, end, heldWatch } from "./held-watch.ts";

const change = (type: string, name: string | undefined, uid = name) => ({
  object: {
    metadata: { creationTimestamp: "2026-01-01T00:00:00Z", name, uid },
    status: { phase: "Active" },
  },
  type,
});

const watch = heldWatch((kubernetes, hooks) =>
  kubernetes.watchKind(namespaceSpec, hooks)
);

const names = (published: readonly unknown[]) =>
  Schema.decodeUnknownEffect(
    Schema.Tuple([
      Schema.Struct({
        type: Schema.Literals(["SYNC"]),
        values: Schema.Array(Schema.Struct({ name: Schema.String })),
      }),
    ])
  )(published).pipe(
    Effect.map(([event]) => event.values.map(({ name }) => name))
  );

it.effect("a snapshot that keeps progressing outlasts ten seconds", () =>
  Effect.gen(function* () {
    const { published, send, statuses } = yield* watch;
    const sent = Array.from({ length: 12 }, (_, index) => `ns-${index}`);
    for (const name of sent) {
      yield* send(change("ADDED", name));
      yield* TestClock.adjust("1 second");
    }
    assert.deepEqual(statuses, []);
    yield* send(end);
    yield* delivered;
    assert.deepEqual(yield* names(published), sent);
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

it.effect("a delete releases the name for a new object", () =>
  Effect.gen(function* () {
    const { published, send } = yield* watch;
    yield* send(change("ADDED", "gone"));
    yield* send(change("ADDED", "kept"));
    yield* send(change("DELETED", "gone"));
    yield* send(change("DELETED", "kept"));
    yield* send(change("ADDED", "kept", "another"));
    yield* send(end);
    yield* delivered;
    assert.deepEqual(yield* names(published), ["kept"]);
  })
);

it.effect("a change that names no object publishes no snapshot", () =>
  Effect.gen(function* () {
    const items = yield* Queue.unbounded<
      WatchItem<string>,
      KubernetesError | Cause.Done
    >();
    yield* Queue.offerAll(items, [
      {
        ref: { uid: "a" },
        type: "MODIFIED",
        readable: true,
        value: Option.some("unreadable"),
      },
      { type: "INITIAL_END" },
    ]);
    const error = yield* Effect.flip(
      initialSnapshot(items, "/fixture", noIdentities())
    );
    assert.include(error.message, "names no object");
  })
);
