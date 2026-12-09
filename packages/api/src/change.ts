import { Schema } from "effect";

// Large collections cannot afford whole state on every change: the pods
// list at ten thousand rows would resend all of them per event. A
// Change stream sends the snapshot once, then only what moved. The
// client folds; the fold is total, so a dropped element shows up as a
// wrong list, never a crash — and reconnect always starts with a fresh
// snapshot, so no delta is ever replayed across a gap.
export const Change = <Row extends ReturnType<typeof Schema.Struct>>(
  row: Row
) =>
  Schema.Union([
    Schema.TaggedStruct("snapshot", { rows: Schema.Array(row) }),
    Schema.TaggedStruct("upsert", { row }),
    Schema.TaggedStruct("remove", { key: Schema.String }),
  ]);
export type Change<Row> =
  | { readonly _tag: "snapshot"; readonly rows: readonly Row[] }
  | { readonly _tag: "upsert"; readonly row: Row }
  | { readonly _tag: "remove"; readonly key: string };

// The client-side fold. `keyOf` names the row's identity — the same
// key the server's `remove` events carry. An upsert before any
// snapshot starts a list with that one row, so a late subscriber can
// join mid-stream; a remove for an absent key is a no-op, because the
// server may have already moved it between two snapshots.
export const foldChanges =
  <Row>(
    keyOf: (row: Row) => string
  ): ((state: readonly Row[], change: Change<Row>) => readonly Row[]) =>
  (state, change) => {
    if (change._tag === "snapshot") {
      return change.rows;
    }
    if (change._tag === "upsert") {
      const key = keyOf(change.row);
      const kept = state.filter((existing) => keyOf(existing) !== key);
      return [...kept, change.row];
    }
    return state.filter((existing) => keyOf(existing) !== change.key);
  };
