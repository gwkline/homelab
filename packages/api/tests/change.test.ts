// SP-08's done condition, as a property: folding ANY change sequence
// equals the server's final state. Generated sequences of snapshot /
// upsert / remove are folded and compared against a reference model
// built from the same events; a divergence is a lost or wrongly-ordered
// row, which is exactly the bug this contract exists to prevent.
import { it } from "@effect/vitest";
import { Schema } from "effect";
import { assert } from "vitest";

import type { Change } from "../src/change.ts";
import { foldChanges } from "../src/change.ts";

const Row = Schema.Struct({
  name: Schema.String,
  ready: Schema.Boolean,
});
type Row = typeof Row.Type;

const keyOf = (row: Row): string => row.name;

// The reference model: replay the same events into a plain Map, which
// cannot drop or reorder by construction.
const model = (events: readonly Change<Row>[]): Row[] => {
  const state = new Map<string, Row>();
  for (const event of events) {
    if (event._tag === "snapshot") {
      state.clear();
      for (const row of event.rows) {
        state.set(keyOf(row), row);
      }
    } else if (event._tag === "upsert") {
      state.set(keyOf(event.row), event.row);
    } else {
      state.delete(event.key);
    }
  }
  return sorted([...state.values()]);
};

const sorted = (rows: readonly Row[]): Row[] =>
  [...rows].toSorted((left, right) => compare(keyOf(left), keyOf(right)));

const compare = (left: string, right: string): number => {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
};

// A seeded generator: every fold of the same sequence must agree with
// the model, and the sequence space (snapshot/upsert/remove over a
// small row set) covers every transition the protocol defines.
const NAMES = ["alpha", "beta", "gamma"] as const;
const event = (seed: number, step: number): Change<Row> => {
  const pick = seed * 31 + step * 17;
  const name = NAMES[pick % NAMES.length];
  const kind = pick % 3;
  if (kind === 0) {
    return {
      _tag: "snapshot",
      rows: NAMES.slice(0, Math.floor(pick / 4) % 4).map((each, i) => ({
        name: each,
        ready: (pick + i) % 2 === 0,
      })),
    };
  }
  if (kind === 1) {
    return { _tag: "upsert", row: { name, ready: pick % 2 === 0 } };
  }
  return { _tag: "remove", key: name };
};

it.prop(
  "folding any change sequence equals the model",
  [Schema.Int],
  ([seed]) => {
    const steps = Math.abs(seed % 40) + 1;
    const events: Change<Row>[] = [];
    let folded: readonly Row[] = [];
    for (let step = 0; step < steps; step += 1) {
      const each = event(seed, step);
      events.push(each);
      folded = foldChanges<Row>(keyOf)(folded, each);
    }
    assert.deepEqual(sorted([...folded]), model(events));
  }
);

it("an upsert before any snapshot starts a list with that row", () => {
  const folded = foldChanges<Row>(keyOf)([], {
    _tag: "upsert",
    row: { name: "alpha", ready: true },
  });
  assert.deepEqual(folded, [{ name: "alpha", ready: true }]);
});

it("a remove for an absent key is a no-op, not a failure", () => {
  const folded = foldChanges<Row>(keyOf)([{ name: "alpha", ready: true }], {
    _tag: "remove",
    key: "omega",
  });
  assert.deepEqual(folded, [{ name: "alpha", ready: true }]);
});

it("an upsert replaces the row with the same key, wherever it sat", () => {
  let folded: readonly Row[] = [];
  folded = foldChanges<Row>(keyOf)(folded, {
    _tag: "upsert",
    row: { name: "alpha", ready: false },
  });
  folded = foldChanges<Row>(keyOf)(folded, {
    _tag: "upsert",
    row: { name: "alpha", ready: true },
  });
  assert.deepEqual(folded, [{ name: "alpha", ready: true }]);
});
