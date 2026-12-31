// Servers that give no WatchList end marker, either refusing the WatchList or
// ignoring it: every change still arrives at once from the plain watch, which
// alone can confirm the list, by saying something and never by being quiet.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe } from "vitest";

import { isUnconfirmed } from "../src/errors.ts";
import { delivered } from "./held-watch.ts";
import { relisting } from "./relisting-watch.ts";
import { KINDS } from "./watched-kinds.ts";

const object = (slot: number, life = 0) => ({
  creationTimestamp: "2026-01-01T00:00:00Z",
  generation: 1,
  name: `object-${slot}`,
  namespace: "ns",
  resourceVersion: "2",
  uid: `uid-${slot}-${life}`,
});

const bookmark = {
  object: { metadata: { resourceVersion: "2" } },
  type: "BOOKMARK",
};

// Every confirmed event reports live again.
const changesOf = (statuses: readonly string[]) =>
  statuses.filter((status, at) => status !== statuses[at - 1]);

const SERVERS = ["refuses", "ignores"] as const;

const Steps = Schema.NonEmptyArray(
  Schema.Struct({
    kind: Schema.Literals(["quiet", "bookmark", "change", "delete"]),
    seconds: Schema.Literals([0, 9, 70]),
    slot: Schema.Literals([0, 1, 2]),
  })
).check(Schema.isMaxLength(8));

// Slots 0 and 1 are listed; a change to a slot nothing holds adds it.
const script = (steps: typeof Steps.Type, body: object) => {
  const held = new Set([0, 1]);
  const lives = [0, 0, 0];
  return steps.map(({ kind, seconds, slot }) => {
    if (kind === "quiet" || kind === "bookmark") {
      return {
        line: kind === "bookmark" ? bookmark : undefined,
        seconds,
        type: undefined,
      };
    }
    let type = held.has(slot) ? "MODIFIED" : "ADDED";
    if (kind === "delete" && held.has(slot)) {
      type = "DELETED";
    }
    const life = lives[slot] ?? 0;
    if (type === "DELETED") {
      held.delete(slot);
      lives[slot] = life + 1;
    } else {
      held.add(slot);
    }
    const sent = { ...body, metadata: object(slot, life) };
    return { line: { object: sent, type }, seconds, type };
  });
};

for (const [label, watched, body] of KINDS) {
  const rows = (slots: readonly number[]) =>
    slots.map((slot) => ({ ...body, metadata: object(slot) }));

  describe.each(SERVERS)(`${label}, a server that %s WatchList`, (server) => {
    it.effect.prop(
      "delivers every change at once and is live only once the watch speaks",
      [Steps],
      ([steps]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(watched, server, [rows([0, 1])]);
          yield* delivered;
          const expected: string[] = ["listed"];
          let proven = false;
          for (const { line, seconds, type } of script(steps, body)) {
            if (line !== undefined) {
              yield* watch.send(line);
              if (!proven) {
                proven = true;
                expected.push("SYNC");
              }
              if (type !== undefined) {
                expected.push(type);
              }
            }
            const seen = () =>
              watch.published.map((event) =>
                isUnconfirmed(event) ? "listed" : event.type
              );
            assert.deepEqual(seen(), expected);
            yield* TestClock.adjust(`${seconds} seconds`);
            yield* delivered;
            // Time alone changes nothing.
            assert.deepEqual(seen(), expected);
            assert.deepEqual(changesOf(watch.statuses), proven ? ["live"] : []);
          }
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 15 }, timeout: 120_000 }
    );

    it.effect.prop(
      "keeps confirmed rows over a new list until the watch speaks",
      [
        Schema.Array(Schema.Literals([0, 1, 2])).check(Schema.isMaxLength(3)),
        Schema.Boolean,
      ],
      ([relisted, changes]) =>
        Effect.gen(function* () {
          const slots = [...new Set(relisted)];
          const watch = yield* relisting(watched, server, [
            rows([0, 1]),
            rows(slots),
          ]);
          yield* watch.send(bookmark);
          yield* watch.close;
          yield* TestClock.adjust("2 seconds");
          yield* delivered;
          const last = () => {
            const event = watch.published.at(-1);
            return event?.type === "SYNC"
              ? [isUnconfirmed(event), event.values.length]
              : [];
          };
          assert.deepEqual(last(), [true, new Set([0, 1, ...slots]).size]);
          assert.deepEqual(changesOf(watch.statuses), ["live", "reconnecting"]);
          if (changes) {
            yield* watch.send(bookmark);
            assert.deepEqual(last(), [false, slots.length]);
            assert.deepEqual(changesOf(watch.statuses), [
              "live",
              "reconnecting",
              "live",
            ]);
          }
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 8 }, timeout: 120_000 }
    );
  });

  it.effect(
    `${label}: a list body that never ends gives way to the watch`,
    () =>
      Effect.gen(function* () {
        const watch = yield* relisting(watched, "ignores", []);
        yield* delivered;
        yield* TestClock.adjust("59 seconds");
        yield* delivered;
        assert.strictEqual(watch.watchLists(), 0);
        yield* TestClock.adjust("2 seconds");
        yield* delivered;
        assert.strictEqual(watch.watchLists(), 1);
        assert.deepEqual(watch.published, []);
      }).pipe(Effect.provide(TestClock.layer()), Effect.scoped)
  );
}
