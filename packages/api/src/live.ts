import { Schema } from "effect";

// Why a watch stream last changed: live (events flowing), reconnecting
// (transport dropped, backoff in progress, data is ageing), unconfirmed
// (rows and changes arrive, but the watch has not yet shown it is healthy), or
// permission-denied (the API refused us; the last data stays on screen
// with this state so a broken cluster never looks like an empty one).
// Shared by every Live envelope so pages state it one way.
export const WatchStatus = Schema.Literals([
  "live",
  "reconnecting",
  "unconfirmed",
  "permission-denied",
]);
export type WatchStatus = typeof WatchStatus.Type;

// The whole-state envelope for a small collection Console lists: the
// rows, why the data is the way it is, and how old it is.
// `lastUpdatedAt` is the last event's time; `since` is when the current
// status began, so the UI can say "reconnecting for 40s". A null pair
// means the feed has produced nothing yet — an honest empty state,
// never a zero wearing the shape of a timestamp.
export const Live = <Row extends ReturnType<typeof Schema.Struct>>(row: Row) =>
  Schema.Struct({
    lastUpdatedAt: Schema.NullOr(Schema.String),
    rows: Schema.Array(row),
    since: Schema.NullOr(Schema.String),
    status: WatchStatus,
  });
export interface Live<Row> {
  readonly lastUpdatedAt: string | null;
  readonly rows: readonly Row[];
  readonly since: string | null;
  readonly status: WatchStatus;
}
