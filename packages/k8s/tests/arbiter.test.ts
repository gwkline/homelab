import { it } from "@effect/vitest";
import { Effect, Fiber, Schema } from "effect";
import { assert } from "vitest";

import { arbiter } from "../src/arbiter.ts";

const Watch = Schema.Literals(["listing", "plain"]);

it.effect.prop(
  "only the first watch to claim wins, and only the other has lost",
  [Watch, Schema.Array(Watch).check(Schema.isMaxLength(4))],
  ([first, later]) =>
    Effect.gen(function* () {
      const race = yield* arbiter;
      const other = first === "plain" ? "listing" : "plain";
      const winning = yield* Effect.forkChild(race.lost(first), {
        startImmediately: true,
      });
      assert.isUndefined(race.winner());
      assert.isTrue(yield* race.claim(first));
      for (const watch of later) {
        assert.strictEqual(yield* race.claim(watch), watch === first);
      }
      assert.strictEqual(race.winner(), first);
      assert.isTrue(yield* race.lost(other));
      assert.isUndefined(winning.pollUnsafe());
      yield* Fiber.interrupt(winning);
    })
);
