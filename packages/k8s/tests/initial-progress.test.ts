// Only progress keeps an unfinished snapshot waiting, however long it takes.
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import { externalSecretSpec } from "../src/kinds/external-secrets.ts";
import { namespaceSpec } from "../src/kinds/namespace.ts";
import type { KindSpec } from "../src/registry.ts";
import { delivered, end, heldWatch } from "./held-watch.ts";
import type { Watched } from "./held-watch.ts";

const kind =
  <A>(spec: KindSpec<A>): Watched =>
  (kubernetes, hooks) =>
    kubernetes.watchKind(spec, hooks);

const identity = (name: string, uid: string) => ({
  creationTimestamp: "2026-01-01T00:00:00Z",
  name,
  namespace: "ns",
  uid,
});

it.effect("updates alone do not keep a snapshot waiting", () =>
  Effect.gen(function* () {
    const { published, send, statuses } = yield* heldWatch(kind(namespaceSpec));
    for (let step = 0; step < 4; step += 1) {
      assert.deepEqual(statuses, []);
      yield* send({
        object: {
          metadata: identity("a", "uid-a"),
          status: { phase: step % 2 === 0 ? "Active" : "Terminating" },
        },
        type: "MODIFIED",
      });
      yield* TestClock.adjust("2600 millis");
    }
    yield* delivered;
    assert.deepEqual(published, []);
    assert.deepEqual(statuses, ["reconnecting"]);
  })
);

it.effect("a snapshot still growing after a minute is finished", () =>
  Effect.gen(function* () {
    const { published, send, statuses } = yield* heldWatch(kind(namespaceSpec));
    for (let index = 0; index < 720; index += 1) {
      const name = `ns-${index}`;
      yield* send({
        object: {
          metadata: identity(name, name),
          status: { phase: "Active" },
        },
        type: "ADDED",
      });
      if (index % 40 === 39) {
        yield* TestClock.adjust("5 seconds");
      }
    }
    yield* send(end);
    yield* delivered;
    assert.deepEqual(
      published.map((event) =>
        event.type === "SYNC" ? event.values.length : event.type
      ),
      [720]
    );
    assert.notInclude(statuses, "reconnecting");
  })
);

it.effect("an ExternalSecret that repeats without decoding is dropped", () =>
  Effect.gen(function* () {
    const { published, send, statuses } = yield* heldWatch(
      kind(externalSecretSpec)
    );
    const broken = { metadata: identity("a", "uid-a"), status: 7 };
    for (let second = 0; second < 10; second += 1) {
      yield* send({ object: broken, type: "ADDED" });
      yield* TestClock.adjust("1 second");
    }
    yield* delivered;
    assert.deepEqual(published, []);
    assert.deepEqual(statuses, ["reconnecting"]);
  })
);

for (const [label, spec, status] of [
  ["Namespace", namespaceSpec, undefined],
  ["ExternalSecret", externalSecretSpec, 7],
] as const) {
  for (const type of ["ADDED", "MODIFIED"]) {
    it.effect(`distinct unreadable ${label} ${type} events time out`, () =>
      Effect.gen(function* () {
        const { published, send, statuses } = yield* heldWatch(
          kind<unknown>(spec)
        );
        for (let second = 0; second < 10; second += 1) {
          assert.deepEqual(statuses, []);
          yield* send({
            object: {
              metadata: identity(`n-${second}`, `uid-${second}`),
              status,
            },
            type,
          });
          yield* TestClock.adjust("1 second");
        }
        yield* delivered;
        assert.deepEqual(published, []);
        assert.deepEqual(statuses, ["reconnecting"]);
      })
    );
  }
}
