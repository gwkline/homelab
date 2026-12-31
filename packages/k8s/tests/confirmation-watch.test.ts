// A plain watch confirms its list only by that rule, and either watch carries
// on while the other fails.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe } from "vitest";

import { isUnconfirmed } from "../src/errors.ts";
import type { ResourceEvent } from "../src/errors.ts";
import { lineOf, named, Shape, vouches } from "./confirmation-shapes.ts";
import { delivered, end } from "./held-watch.ts";
import { relisting } from "./relisting-watch.ts";
import { KINDS } from "./watched-kinds.ts";

const Lists = Schema.Literals(["empty", "populated", "retained"]);

const confirmedOf = (published: readonly ResourceEvent<unknown>[]) =>
  published.filter((event) => !isUnconfirmed(event));

for (const [label, watched, body] of KINDS) {
  const rows = (slots: readonly number[]) =>
    slots.map((slot) => ({ ...body, metadata: named(label, slot) }));

  // A watch whose current list is empty or not, over confirmed rows or not.
  const listing = (lists: typeof Lists.Type) =>
    Effect.gen(function* () {
      const held = lists === "populated" ? [0, 1] : [];
      const watch = yield* relisting(watched, "ignores", [
        ...(lists === "retained" ? [rows([0, 1])] : []),
        rows(held),
      ]);
      if (lists === "retained") {
        yield* watch.send({
          object: { metadata: { resourceVersion: "2" } },
          type: "BOOKMARK",
        });
        yield* watch.close;
        yield* TestClock.adjust("2 seconds");
      }
      yield* delivered;
      return { before: watch.published.length, held, watch };
    });

  describe(label, () => {
    it.effect.prop(
      "is confirmed only by a line that meets the rule",
      [Lists, Schema.NonEmptyArray(Shape).check(Schema.isMaxLength(4))],
      ([lists, shapes]) =>
        Effect.gen(function* () {
          const { before, held, watch } = yield* listing(lists);
          let met = false;
          const live = () => watch.statuses.filter((at) => at === "live");
          const lives = live().length;
          for (const shape of shapes) {
            if (shape.type === "END") {
              yield* watch.list(end);
              met = true;
            } else {
              yield* watch.send(lineOf(shape, body, label));
              met ||= vouches(shape, label, held);
            }
            if (!met) {
              assert.deepEqual(confirmedOf(watch.published.slice(before)), []);
              assert.strictEqual(live().length, lives);
            }
          }
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 40 }, timeout: 120_000 }
    );

    it.effect.each([
      [
        "a bookmark without a resourceVersion",
        "empty",
        { object: { metadata: {} }, type: "BOOKMARK" },
      ],
      [
        "a delete of an object the current list does not hold",
        "retained",
        {
          object: {
            ...body,
            metadata: { ...named(label, 2), resourceVersion: "2" },
          },
          type: "DELETED",
        },
      ],
    ] as const)("is not confirmed by %s", ([, lists, line]) =>
      Effect.gen(function* () {
        const { before, watch } = yield* listing(lists);
        yield* watch.send(line);
        assert.deepEqual(confirmedOf(watch.published.slice(before)), []);
        const last = watch.published.at(-1);
        assert.strictEqual(
          last?.type === "SYNC" ? last.values.length : undefined,
          lists === "retained" ? 2 : 0
        );
      }).pipe(Effect.provide(TestClock.layer()), Effect.scoped)
    );

    it.effect.prop(
      "includes the confirming change in its first confirmed reading",
      [Schema.Literals(["ADDED", "MODIFIED", "DELETED"])],
      ([type]) =>
        Effect.gen(function* () {
          const { before, watch } = yield* listing("populated");
          const slot = type === "ADDED" ? 2 : 0;
          yield* watch.send({
            object: {
              ...body,
              metadata: { ...named(label, slot), resourceVersion: "2" },
            },
            type,
          });
          const [first, ...rest] = watch.published.slice(before);
          assert(first?.type === "SYNC" && !isUnconfirmed(first));
          assert.strictEqual(
            first.values.length,
            { ADDED: 3, DELETED: 1, MODIFIED: 2 }[type]
          );
          assert.deepEqual(
            rest.map((event) => event.type),
            [type]
          );
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 6 } }
    );

    it.effect.prop(
      "keeps the WatchList when the plain watch fails first",
      [Schema.Literals([410, 422, "expired", "closed"])],
      ([failure]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(
            watched,
            "ignores",
            [rows([0])],
            typeof failure === "number" ? failure : 200
          );
          yield* delivered;
          yield* watch.list({
            object: { ...body, metadata: named(label, 0) },
            type: "ADDED",
          });
          if (failure === "expired") {
            yield* watch.send({ object: { code: 410 }, type: "ERROR" });
          } else if (failure === "closed") {
            yield* watch.close;
          }
          yield* watch.list(end);
          assert.strictEqual(confirmedOf(watch.published).length, 1);
          assert.deepEqual(watch.statuses, ["live"]);
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 8 } }
    );

    it.effect.prop(
      "reports a refused plain watch as permanent once the WatchList gives up too",
      [Schema.Literals(["refuses", "ignores"])],
      ([server]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(watched, server, [rows([0])], 403);
          yield* delivered;
          yield* TestClock.adjust("11 seconds");
          yield* delivered;
          assert.strictEqual(watch.statuses[0], "permanent");
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 4 } }
    );

    it.effect("reconnects once both watches have failed", () =>
      Effect.gen(function* () {
        const watch = yield* relisting(watched, "refuses", [rows([0])]);
        yield* delivered;
        assert.deepEqual(watch.statuses, []);
        yield* watch.send({ object: { code: 410 }, type: "ERROR" });
        assert.deepEqual(watch.statuses, ["reconnecting"]);
      }).pipe(Effect.provide(TestClock.layer()), Effect.scoped)
    );

    it.effect.prop(
      "takes one winner and cancels the other watch",
      [Schema.Literals(["watchList", "plain", "both"])],
      ([first]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(watched, "ignores", [rows([0])]);
          yield* delivered;
          const mark = {
            object: { metadata: { resourceVersion: "2" } },
            type: "BOOKMARK",
          };
          yield* watch.list({
            object: { ...body, metadata: named(label, 0) },
            type: "ADDED",
          });
          if (first === "plain") {
            yield* watch.send(mark);
          } else if (first === "watchList") {
            yield* watch.list(end);
          } else {
            yield* Effect.all([watch.list(end), watch.send(mark)], {
              concurrency: 2,
            });
          }
          assert.strictEqual(confirmedOf(watch.published).length, 1);
          assert.strictEqual(watch.cancelled.length, 1);
          if (first !== "both") {
            assert.deepEqual(watch.cancelled, [
              first === "plain" ? "watchList" : "plain",
            ]);
          }
          const seen = watch.published.length;
          yield* watch.list(end);
          yield* watch.send(mark);
          assert.strictEqual(watch.published.length, seen);
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 8 } }
    );
  });
}
