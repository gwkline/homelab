// The tenth review's promise on top of the other three: a first load or a
// reconnect shows the rows a list has, whatever the watch then does, without
// calling them confirmed.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe } from "vitest";

import { isUnconfirmed } from "../src/errors.ts";
import type { ResourceEvent } from "../src/errors.ts";
import { delivered, end, heldWatch } from "./held-watch.ts";
import { KINDS } from "./watched-kinds.ts";

const object = (slot: number, namespace = "ns") => ({
  creationTimestamp: "2026-01-01T00:00:00Z",
  generation: 1,
  name: `object-${slot}`,
  namespace,
  uid: `uid-${slot}`,
});

const bookmark = { object: { metadata: {} }, type: "BOOKMARK" };

const Noise = Schema.Literals(["bookmark", "nameless", "unreadable", "added"]);
const Steps = Schema.NonEmptyArray(
  Schema.Struct({ noise: Noise, seconds: Schema.Literals([0, 5, 9]) })
).check(Schema.isMaxLength(8));

const noiseLine = (noise: typeof Noise.Type, slot: number, body: object) => {
  if (noise === "bookmark") {
    return bookmark;
  }
  if (noise === "nameless") {
    return { object: {}, type: "ADDED" };
  }
  return noise === "added"
    ? { object: { ...body, metadata: object(slot) }, type: "ADDED" }
    : { object: { metadata: object(slot), spec: 1 }, type: "ADDED" };
};

const sizes = (published: readonly ResourceEvent<unknown>[]) =>
  published.map((event) =>
    event.type === "SYNC"
      ? [isUnconfirmed(event) ? "listed" : "confirmed", event.values.length]
      : [event.type]
  );

for (const [label, watched, body] of KINDS) {
  describe(label, () => {
    const listed = [0, 1].map((slot) => ({ ...body, metadata: object(slot) }));
    // Only credential sync makes a row of what it cannot read.
    const counted = label === "externalSecrets";

    it.effect.prop(
      "listed rows show at once, confirmed only by the watch, and stay",
      [Steps, Schema.Boolean],
      ([steps, finishes]) =>
        Effect.gen(function* () {
          const watch = yield* heldWatch(watched, listed);
          yield* delivered;
          assert.deepEqual(sizes(watch.published), [["listed", 2]]);
          // Without an end the script repeats until the attempt is too old.
          let elapsed = 0;
          for (let at = 0; finishes ? at < steps.length : elapsed <= 600;) {
            const { noise, seconds } = steps[at % steps.length] ?? steps[0];
            yield* watch.send(noiseLine(noise, at % 3, body));
            const wait = finishes ? seconds : seconds || 5;
            yield* TestClock.adjust(`${wait} seconds`);
            elapsed += wait;
            at += 1;
          }
          if (!finishes) {
            yield* delivered;
            assert.deepEqual(watch.statuses.slice(0, 1), ["reconnecting"]);
            assert.notInclude(watch.statuses, "live");
            assert.isTrue(watch.published.every(isUnconfirmed));
            assert.isTrue(
              watch.published.every(
                (event) => event.type === "SYNC" && event.values.length === 2
              )
            );
            return;
          }
          const sent = steps.map(({ noise }, at) => ({ noise, slot: at % 3 }));
          const slots = new Set(
            sent
              .filter(
                ({ noise }) =>
                  noise === "added" || (counted && noise === "unreadable")
              )
              .map(({ slot }) => slot)
          );
          const nameless = sent.filter(({ noise }) => noise === "nameless");
          yield* watch.send(end);
          yield* delivered;
          assert.deepEqual(sizes(watch.published), [
            ["listed", 2],
            ["confirmed", slots.size + (counted ? nameless.length : 0)],
          ]);
          assert.deepEqual(watch.statuses, ["live"]);
          // Confirmed or not, another namespace proves nothing about a row.
          yield* watch.send({
            object: { ...body, metadata: object(0, "other") },
            type: "DELETED",
          });
          yield* delivered;
          if (slots.has(0)) {
            assert.strictEqual(watch.published.length, 2);
            assert.deepEqual(watch.statuses, ["live", "reconnecting"]);
          }
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 25 }, timeout: 120_000 }
    );

    it.effect("a nameless item is one unreadable object", () =>
      Effect.gen(function* () {
        const { published, send, statuses } = yield* heldWatch(watched);
        yield* send({
          object: { ...body, metadata: object(0) },
          type: "ADDED",
        });
        yield* send({ object: {}, type: "ADDED" });
        yield* send(end);
        yield* delivered;
        assert.deepEqual(sizes(published), [["confirmed", counted ? 2 : 1]]);
        assert.deepEqual(statuses, ["live"]);
      })
    );
  });
}
