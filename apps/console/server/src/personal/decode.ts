import { Schema } from "effect";

const Delivery = Schema.Literals([
  "queued",
  "accepted",
  "received",
  "read",
  "unknown",
]);
export type DeliveryState = typeof Delivery.Type;

const eventReference = {
  eventKey: Schema.NonEmptyString,
  opaqueRef: Schema.String,
};
const Event = Schema.Struct({
  ...eventReference,
  expiresAtMs: Schema.Finite,
});
export type ReminderEvent = typeof Event.Type;

const Inbox = Schema.Struct({
  ...eventReference,
  deliveredAtMs: Schema.Finite,
  readAtMs: Schema.NullOr(Schema.Finite),
  state: Schema.Literals(["queued", "received", "read"]),
});
export type InboxItem = typeof Inbox.Type;

const Entry = Schema.Struct({
  ...Event.fields,
  acceptedAtMs: Schema.NullOr(Schema.Finite),
  inbox: Schema.NullOr(Inbox),
  primaryAttempts: Schema.Int,
  queuedAtMs: Schema.Finite,
  readAtMs: Schema.NullOr(Schema.Finite),
  receivedAtMs: Schema.NullOr(Schema.Finite),
  state: Delivery,
});
export type OutboxEntry = typeof Entry.Type;

const Snapshot = Schema.fromJsonString(Schema.Array(Entry));
export const decodeSnapshot = Schema.decodeSync(Snapshot);
export const encodeSnapshot = Schema.encodeSync(Snapshot);
