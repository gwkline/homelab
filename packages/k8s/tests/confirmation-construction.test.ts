// No path takes a feed live except through the rule: whatever either watch
// sends, the rule itself is the judge of whether any line could have.
import { it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe } from "vitest";

import { confirms } from "../src/confirmation.ts";
import { objectRef } from "../src/decode.ts";
import { isUnconfirmed, statusAfter } from "../src/errors.ts";
import type { ResourceEvent } from "../src/errors.ts";
import { clusterSecretStoreSpec } from "../src/kinds/external-secrets.ts";
import { usableVersion } from "../src/resource-version.ts";
import { eventFor } from "../src/watch-event.ts";
import { clusterScoped, named } from "./confirmation-shapes.ts";
import { delivered } from "./held-watch.ts";
import { relisting } from "./relisting-watch.ts";
import { KINDS } from "./watched-kinds.ts";

const Text = Schema.Union([
  Schema.Literals(["", " ", " \t", "\n", "\u00A0", "1", "other"]),
  Schema.String,
]);
// The held object's own value, any other, or none.
const Field = Schema.Union([Schema.Literals(["own", "missing"]), Text]);
const Step = Schema.Struct({
  channel: Schema.Literals(["plain", "watchList"]),
  marker: Schema.Boolean,
  name: Field,
  namespace: Field,
  type: Schema.Literals(["ADDED", "MODIFIED", "DELETED", "BOOKMARK"]),
  uid: Field,
  version: Schema.Union([Schema.Literal("missing"), Text]),
});

const given = (field: string, own: string | undefined) => {
  if (field === "missing") {
    return;
  }
  return field === "own" ? own : field;
};

const lineOf = (step: typeof Step.Type, body: object, label: string) => {
  const own = named(label, 0);
  const resourceVersion = given(step.version, "2");
  if (step.type === "BOOKMARK") {
    const annotations = step.marker
      ? { "k8s.io/initial-events-end": "true" }
      : {};
    return {
      object: { metadata: { annotations, resourceVersion } },
      type: step.type,
    };
  }
  const metadata = {
    ...own,
    name: given(step.name, own.name),
    namespace: given(step.namespace, own.namespace),
    resourceVersion,
    uid: given(step.uid, own.uid),
  };
  return { object: { ...body, metadata }, type: step.type };
};

const lineJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

for (const [label, watched, body] of KINDS) {
  const held = [{ ...body, metadata: named(label, 0) }];

  describe(label, () => {
    it.effect.prop(
      "is never live without a line the rule accepts",
      [
        Schema.Literals(["refuses", "ignores"]),
        Schema.NonEmptyArray(Step).check(Schema.isMaxLength(4)),
      ],
      ([server, steps]) =>
        Effect.gen(function* () {
          const watch = yield* relisting(watched, server, [held]);
          yield* delivered;
          let accepted = false;
          for (const step of steps) {
            const line = lineOf(step, body, label);
            const item = yield* eventFor(lineJson(line), Effect.succeed).pipe(
              Effect.option
            );
            // Only the end marker speaks for a WatchList.
            const reaches =
              step.channel === "plain" ||
              (server === "ignores" &&
                Option.isSome(item) &&
                item.value.type === "INITIAL_END");
            accepted ||=
              reaches &&
              Option.isSome(item) &&
              confirms(
                item.value,
                held.map(objectRef),
                clusterScoped.has(label)
              );
            yield* step.channel === "plain"
              ? watch.send(line)
              : watch.list(line);
            if (!accepted) {
              assert.deepEqual(
                watch.published.filter((event) => !isUnconfirmed(event)),
                [],
                lineJson(steps)
              );
              assert.notInclude(watch.statuses, "live");
            }
          }
        }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
      { arbitrary: { runs: 150 }, timeout: 120_000 }
    );
  });
}

// A polled kind has no watch, so its list is put to the same rule.
it.effect.prop(
  "a polled list is live only if the rule accepts its version",
  [Text],
  ([version]) =>
    Effect.gen(function* () {
      const watch = yield* relisting(
        (kubernetes, hooks) =>
          kubernetes.watchKind(clusterSecretStoreSpec, hooks),
        "ignores",
        [[]],
        200,
        { version }
      );
      yield* delivered;
      const accepted = confirms(
        { resourceVersion: usableVersion(version), type: "BOOKMARK" },
        [],
        false
      );
      assert.strictEqual(
        watch.published.some((event) => !isUnconfirmed(event)),
        accepted
      );
      assert.strictEqual(watch.statuses.includes("live"), accepted);
    }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
  { arbitrary: { runs: 30 } }
);

const Events = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("SYNC"),
    unconfirmed: Schema.optionalKey(Schema.Literal(true)),
    values: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literals(["ADDED", "MODIFIED", "DELETED"]),
    value: Schema.String,
  }),
]);

// What every feed in Console derives its status from.
it.effect.prop(
  "a feed status turns live only on a confirmed reading",
  [
    Events,
    Schema.Literals([
      "live",
      "permission-denied",
      "reconnecting",
      "unconfirmed",
    ]),
  ],
  ([event, current]) =>
    Effect.sync(() => {
      const reading: ResourceEvent<string> = event;
      assert.strictEqual(
        statusAfter(reading, current) === "live",
        event.type === "SYNC" ? !isUnconfirmed(reading) : current === "live"
      );
    })
);
