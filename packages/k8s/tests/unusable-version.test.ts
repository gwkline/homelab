// A resourceVersion that names nothing is neither a place to watch from nor
// evidence, wherever it arrives: what was held before it stays held.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe } from "vitest";

import { isUnconfirmed } from "../src/errors.ts";
import { clusterSecretStoreSpec } from "../src/kinds/external-secrets.ts";
import { named } from "./confirmation-shapes.ts";
import { delivered, end } from "./held-watch.ts";
import { relisting } from "./relisting-watch.ts";
import { KINDS } from "./watched-kinds.ts";

const Around = Schema.Literals(["", "1", "abc", " "]);
const Version = Schema.Union([
  Schema.Literals(["", " ", "\t", " \t", "\n", "\u00A0"]),
  Schema.Struct({
    after: Around,
    before: Around,
    unit: Schema.Int.check(
      Schema.isBetween({ maximum: 0xdf_ff, minimum: 0xd8_00 })
    ),
  }),
  Schema.Literals([1, 0, false]),
  Schema.Null,
  Schema.Undefined,
]);

const versionOf = (version: typeof Version.Type) =>
  typeof version === "object" && version !== null
    ? `${version.before}${String.fromCodePoint(version.unit)}${version.after}`
    : version;

const bookmark = (resourceVersion: unknown) => ({
  object: { metadata: { resourceVersion } },
  type: "BOOKMARK",
});

const marker = (resourceVersion: unknown) => ({
  object: {
    metadata: {
      annotations: { "k8s.io/initial-events-end": "true" },
      resourceVersion,
    },
  },
  type: "BOOKMARK",
});

const Entry = Schema.Literals([
  "ADDED",
  "MODIFIED",
  "plain bookmark",
  "WatchList bookmark",
  "end marker",
]);

for (const [label, watched, body] of KINDS) {
  const object = (slot: number, resourceVersion?: unknown) => ({
    ...body,
    metadata: { ...named(label, slot), resourceVersion },
  });

  // One row confirmed by a plain watch, which then drops.
  const retained = (server: "refuses" | "ignores", relisted: unknown) =>
    Effect.gen(function* () {
      const watch = yield* relisting(watched, server, [[object(0)], []], 200, {
        relisted,
      });
      yield* delivered;
      yield* watch.send(bookmark("2"));
      yield* watch.close;
      const before = watch.published.length;
      yield* TestClock.adjust("2 seconds");
      yield* delivered;
      return { before, watch };
    });

  const assertKept = (
    watch: Effect.Success<ReturnType<typeof retained>>["watch"],
    before: number
  ) => {
    for (const event of watch.published.slice(before)) {
      if (event.type === "SYNC") {
        assert.isTrue(isUnconfirmed(event));
        assert.isAtLeast(event.values.length, 1);
      }
      assert.notStrictEqual(event.type, "DELETED");
    }
    assert.strictEqual(
      watch.statuses.filter((status) => status === "live").length,
      1
    );
  };

  describe(label, () => {
    it.effect.prop(
      "keeps a retained row over a list without a usable resourceVersion",
      [Version, Schema.Literals(["refuses", "ignores"])],
      ([version, server]) =>
        Effect.gen(function* () {
          const { before, watch } = yield* retained(server, versionOf(version));
          // There is nothing to open a plain watch from.
          assert.strictEqual(
            watch.urls.filter(
              (url) =>
                url.includes("watch=true") && !url.includes("sendInitialEvents")
            ).length,
            1
          );
          assert.strictEqual(watch.statuses.at(-1), "reconnecting");
          assertKept(watch, before);
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 25 } }
    );

    it.effect.prop(
      "keeps a retained row over a line without a usable resourceVersion",
      [Version, Entry],
      ([version, entry]) =>
        Effect.gen(function* () {
          const { before, watch } = yield* retained("ignores", "3");
          const value = versionOf(version);
          if (entry === "end marker") {
            yield* watch.list(marker(value));
          } else if (entry === "WatchList bookmark") {
            yield* watch.list(bookmark(value));
          } else if (entry === "plain bookmark") {
            yield* watch.send(bookmark(value));
          } else {
            yield* watch.send({ object: object(1, value), type: entry });
          }
          assertKept(watch, before);
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 40 } }
    );

    it.effect.prop(
      "lets the WatchList confirm over a list it cannot watch from",
      [Version],
      ([version]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(
            watched,
            "ignores",
            [[object(0)]],
            200,
            { version: versionOf(version) }
          );
          yield* delivered;
          yield* watch.list(end);
          assert.deepEqual(watch.statuses, ["live"]);
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 15 } }
    );

    it.effect.prop(
      "carries on with the other watch when one throws",
      [Schema.Literals(["plain", "watchList"])],
      ([thrown]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(watched, "ignores", [[object(0)]]);
          yield* delivered;
          yield* watch.corrupt(thrown);
          yield* thrown === "plain"
            ? watch.list(end)
            : watch.send(bookmark("2"));
          assert.deepEqual(watch.statuses, ["live"]);
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 4 } }
    );

    it.effect.prop(
      "reconnects when a throw leaves no watch",
      [Schema.Literals(["both", "plain winner", "WatchList winner", "alone"])],
      ([how]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(
            watched,
            "ignores",
            [[object(0)]],
            200,
            { version: how === "alone" ? "" : "1" }
          );
          yield* delivered;
          if (how === "both") {
            yield* watch.corrupt("plain");
            yield* watch.corrupt("watchList");
          } else if (how === "plain winner") {
            yield* watch.send(bookmark("2"));
            yield* watch.corrupt("plain");
          } else {
            if (how === "WatchList winner") {
              yield* watch.list(end);
            }
            yield* watch.corrupt("watchList");
          }
          assert.strictEqual(watch.statuses.at(-1), "reconnecting");
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 8 } }
    );
  });
}

it.effect.prop(
  "a polled list without a usable resourceVersion is a failed list",
  [Version],
  ([version]) =>
    Effect.gen(function* () {
      const watch = yield* relisting(
        (kubernetes, hooks) =>
          kubernetes.watchKind(clusterSecretStoreSpec, hooks),
        "ignores",
        [[]],
        200,
        { version: versionOf(version) }
      );
      yield* delivered;
      assert.deepEqual(watch.published, []);
      assert.deepEqual(watch.statuses, ["reconnecting"]);
    }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
  { arbitrary: { runs: 30 } }
);
