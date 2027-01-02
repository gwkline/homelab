// What the shared watch promises whatever a server sends, over generated event
// sequences and every non-polled feed: only proof acts on a held object, a
// snapshot the server finishes is published, and one it never finishes is
// retried within a fixed bound.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe } from "vitest";

import { delivered, end, heldWatch } from "./held-watch.ts";
import type { Watched } from "./held-watch.ts";
import { KINDS } from "./watched-kinds.ts";

const runs = { arbitrary: { runs: 40 }, timeout: 120_000 };

interface Metadata {
  readonly name?: string | undefined;
  readonly namespace?: string | undefined;
  readonly uid?: string | undefined;
}

const line = (type: string, metadata: Metadata, body: object = {}) => ({
  object: {
    ...body,
    metadata: {
      creationTimestamp: "2026-01-01T00:00:00Z",
      generation: 1,
      ...metadata,
    },
  },
  type,
});

const object = (slot: number, generation = 0) => ({
  name: `object-${slot}`,
  namespace: "ns",
  uid: `uid-${slot}-${generation}`,
});

// Each run gets its own clock and connection.
const isolated = <A, E, R>(run: Effect.Effect<A, E, R>) =>
  run.pipe(Effect.provide(TestClock.layer()), Effect.scoped);

const sending = (
  watched: Watched,
  steps: readonly { readonly sent: unknown; readonly seconds: number }[]
) =>
  Effect.gen(function* () {
    const watch = yield* heldWatch(watched);
    for (const { sent, seconds } of steps) {
      yield* watch.send(sent);
      yield* TestClock.adjust(`${seconds} seconds`);
    }
    yield* delivered;
    return watch;
  });

const TYPES = Schema.Literals(["ADDED", "MODIFIED", "DELETED"]);

// An identity field as recorded, as another object's, or not sent.
const Field = Schema.Literals(["same", "other", "missing"]);
const Stranger = Schema.Struct({
  name: Field,
  namespace: Field,
  readable: Schema.Boolean,
  type: TYPES,
  uid: Field,
});

const field = (how: typeof Field.Type, recorded: string | undefined) =>
  ({ missing: undefined, other: "other", same: recorded })[how];

const identityOf = (
  recorded: Metadata,
  stranger: typeof Stranger.Type
): Metadata => ({
  name: field(stranger.name, recorded.name),
  namespace: field(stranger.namespace, recorded.namespace),
  uid: field(stranger.uid, recorded.uid),
});

// Every field an object was recorded under, matching.
const proves = (recorded: Metadata, sent: Metadata) =>
  sent.uid === recorded.uid &&
  sent.namespace === recorded.namespace &&
  (recorded.name === undefined || sent.name === recorded.name);

const Ops = Schema.Array(
  Schema.Struct({
    op: Schema.Literals(["add", "unread", "update", "delete", "noop"]),
    seconds: Schema.Literals([0, 1, 5, 9]),
    slot: Schema.Literals([0, 1, 2]),
  })
).check(Schema.isMaxLength(30));

// What a server may send before the end marker, and what should be read.
const snapshotOf = (
  ops: typeof Ops.Type,
  body: object,
  keepsUnread: boolean
) => {
  const generations = [0, 0, 0];
  const held = new Map<number, boolean>();
  const steps = ops.map(({ op, seconds, slot }, index) => {
    const metadata = object(slot, generations[slot]);
    if (op === "delete") {
      held.delete(slot);
      generations[slot] = (generations[slot] ?? 0) + 1;
      return { seconds, sent: line("DELETED", metadata, body) };
    }
    if (op === "noop") {
      const never = object(100 + index);
      return { seconds, sent: line("DELETED", never, body) };
    }
    const readable = op !== "unread" || keepsUnread;
    held.set(slot, readable || held.get(slot) === true);
    const type = op === "update" ? "MODIFIED" : "ADDED";
    return {
      seconds,
      sent: line(type, metadata, op === "unread" ? {} : body),
    };
  });
  return { expected: [...held.values()].filter(Boolean).length, steps };
};

const Junk = Schema.NonEmptyArray(
  Schema.Struct({
    named: Schema.Boolean,
    slot: Schema.Literals([0, 1, 2, 3]),
    type: TYPES,
  })
).check(Schema.isMaxLength(6));

// Reaches the record by its uid, or by its name in its namespace.
const touches = (recorded: Metadata, sent: Metadata) =>
  sent.uid === recorded.uid ||
  (recorded.name !== undefined &&
    sent.name === recorded.name &&
    sent.namespace === recorded.namespace);

describe.each(KINDS)("%s", (label, watched, body) => {
  for (const nameless of [false, true]) {
    it.effect.prop(
      `only proof acts on a held ${nameless ? "nameless" : "named"} object`,
      [Stranger],
      ([stranger]) => {
        const recorded = nameless
          ? { namespace: "ns", uid: "uid-0" }
          : { name: "a", namespace: "ns", uid: "uid-0" };
        const sent = identityOf(recorded, stranger);
        if (!touches(recorded, sent) || proves(recorded, sent)) {
          return Effect.void;
        }
        return isolated(
          Effect.gen(function* () {
            const { published, statuses } = yield* sending(watched, [
              { seconds: 0, sent: line("ADDED", recorded, body) },
              { seconds: 0, sent: end },
              {
                seconds: 0,
                sent: line(stranger.type, sent, stranger.readable ? body : {}),
              },
            ]);
            assert.deepEqual(
              published.map((event) => event.type),
              ["SYNC"]
            );
            assert.deepEqual(statuses, ["live", "reconnecting"]);
          })
        );
      },
      { arbitrary: { runs: 150 }, timeout: 120_000 }
    );
  }

  it.effect.prop(
    "a snapshot the server finishes is published, however slow",
    [Ops],
    ([ops]) =>
      isolated(
        Effect.gen(function* () {
          const { expected, steps } = snapshotOf(
            ops,
            body,
            label === "externalSecrets"
          );
          const { published, statuses } = yield* sending(watched, [
            ...steps,
            { seconds: 0, sent: end },
          ]);
          assert.deepEqual(
            published.map((event) =>
              event.type === "SYNC" ? event.values.length : event.type
            ),
            [expected]
          );
          assert.notInclude(statuses, "reconnecting");
        })
      ),
    runs
  );

  it.effect.prop(
    "a snapshot the server never finishes is retried within ten minutes",
    [Junk, Schema.Literals([5, 9])],
    ([junk, seconds]) =>
      isolated(
        Effect.gen(function* () {
          const watch = yield* heldWatch(watched);
          for (let sent = 0; sent * seconds <= 600; sent += 1) {
            const step = junk[sent % junk.length] ?? junk[0];
            const metadata = object(step.slot);
            yield* watch.send(
              line(
                step.type,
                step.named ? metadata : { uid: metadata.uid },
                body
              )
            );
            yield* TestClock.adjust(`${seconds} seconds`);
          }
          yield* delivered;
          assert.deepEqual(watch.published, []);
          assert.include(watch.statuses, "reconnecting");
        })
      ),
    runs
  );
});
