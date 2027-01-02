// What a confirming watch does with a blank marker, a refusal and the other
// faults of either of its two requests.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe } from "vitest";

import { isUnconfirmed } from "../src/errors.ts";
import type { ResourceEvent } from "../src/errors.ts";
import { named } from "./confirmation-shapes.ts";
import { delivered, end } from "./held-watch.ts";
import { listingOf } from "./listing-watch.ts";
import { relisting } from "./relisting-watch.ts";
import { KINDS } from "./watched-kinds.ts";

const Blank = Schema.Literals(["", " ", "\t", " \t", "\n", "\u00A0"]);
const Failing = Schema.Literals([401, 403, 404, 410, 422, 500, 503]);
const Opaque = Schema.Literals([
  "opaque+1&tail=%2F",
  "a b",
  "x#y",
  "1&watch=false",
  "%",
  "v=2?",
]);

const confirmedOf = (published: readonly ResourceEvent<unknown>[]) =>
  published.filter((event) => !isUnconfirmed(event));

for (const [label, watched, body] of KINDS) {
  const rows = (slots: readonly number[]) =>
    slots.map((slot) => ({ ...body, metadata: named(label, slot) }));

  const listing = listingOf(watched, rows);

  describe(label, () => {
    it.effect.prop(
      "is not confirmed by a WatchList end marker with a blank resourceVersion",
      [Blank],
      ([resourceVersion]) =>
        Effect.gen(function* () {
          const { before, watch } = yield* listing("retained");
          yield* watch.list({
            object: {
              metadata: {
                annotations: { "k8s.io/initial-events-end": "true" },
                resourceVersion,
              },
            },
            type: "BOOKMARK",
          });
          assert.deepEqual(confirmedOf(watch.published.slice(before)), []);
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 6 } }
    );

    it.effect.prop(
      "reports a refused credential over a later failure of the other watch",
      [Schema.Literals([401, 403]), Schema.Literals(["plain", "watchList"])],
      ([status, refused]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(
            watched,
            "ignores",
            [rows([0])],
            refused === "plain" ? status : 200,
            { watchListStatus: refused === "plain" ? 0 : status }
          );
          yield* delivered;
          const expired = { object: { code: 410 }, type: "ERROR" };
          yield* refused === "plain"
            ? watch.list(expired)
            : watch.send(expired);
          assert.strictEqual(watch.statuses[0], "permanent");
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 8 } }
    );

    it.effect.prop(
      "a refusal the other watch outlived does not end a later attempt",
      [Schema.Literals([401, 403])],
      ([status]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(
            watched,
            "ignores",
            [rows([0])],
            status
          );
          yield* delivered;
          yield* watch.list(end);
          yield* watch.list({ object: { code: 410 }, type: "ERROR" });
          assert.deepEqual(watch.statuses, ["live", "reconnecting"]);
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 4 } }
    );

    it.effect.prop(
      "lets go of a refused watch's unfinished body while the other runs",
      [Failing, Schema.Literals(["plain", "watchList"])],
      ([status, refused]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(
            watched,
            "ignores",
            [rows([0])],
            refused === "plain" ? status : 200,
            { watchListStatus: refused === "plain" ? 0 : status }
          );
          yield* delivered;
          const other = refused === "plain" ? "watchList" : "plain";
          assert.deepEqual([...watch.held], [other]);
          yield* watch.dispose;
          assert.deepEqual([...watch.held], []);
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 8 } }
    );

    it.effect.prop(
      "lets go of a watch that fails on its own stream while the other runs",
      [Schema.Literals(["plain", "watchList"])],
      ([failing]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(watched, "ignores", [rows([0])]);
          yield* delivered;
          const expired = { object: { code: 410 }, type: "ERROR" };
          yield* failing === "plain"
            ? watch.send(expired)
            : watch.list(expired);
          const other = failing === "plain" ? "watchList" : "plain";
          assert.deepEqual([...watch.held], [other]);
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 4 } }
    );

    it.effect.prop(
      "lets go of a refused list's unfinished body",
      [Failing],
      ([listStatus]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(watched, "ignores", [], 200, {
            listStatus,
          });
          yield* delivered;
          assert.isFalse(watch.held.has("list"));
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 4 } }
    );

    it.effect.prop(
      "asks the plain watch for exactly the version it listed",
      [Opaque],
      ([version]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(watched, "ignores", [rows([0])], 200, {
            version,
          });
          yield* delivered;
          const plain = watch.urls.find(
            (url) =>
              url.includes("watch=true") && !url.includes("sendInitialEvents")
          );
          const query = new URL(plain ?? "").searchParams;
          assert.strictEqual(query.get("resourceVersion"), version);
          assert.deepEqual([...query.keys()].toSorted(), [
            "allowWatchBookmarks",
            "resourceVersion",
            "watch",
          ]);
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 8 } }
    );
  });
}
