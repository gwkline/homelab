// The shapes of a manual trip review and the commands that change it.
import { Schema } from "effect";

import { isCalendarDate } from "./travel-dates.ts";

const text = (max: number) =>
  Schema.String.check(
    Schema.isMaxLength(max),
    Schema.makeFilter((value) => value.trim() !== "")
  );
// A pointer such as `doc:passport-a`. No slashes or spaces, so a path, URL or
// pasted document body cannot be stored here.
const OpaqueRef = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][\w.:-]{0,63}$/u)
);
const CalendarDate = Schema.String.check(Schema.makeFilter(isCalendarDate));
const LeadDays = Schema.Natural.check(Schema.isLessThanOrEqualTo(730));

const Leg = Schema.Struct({ local: Schema.String, zone: Schema.String });
export const Trip = Schema.Struct({ departure: Leg, return: Leg });
export type Trip = typeof Trip.Type;

const ChecklistItem = Schema.Struct({
  done: Schema.Boolean,
  id: Schema.String,
  leadDays: LeadDays,
  title: Schema.String,
});
export type ChecklistItem = typeof ChecklistItem.Type;

const DocumentReference = Schema.Struct({
  expiresOn: Schema.NullOr(Schema.String),
  group: Schema.String,
  id: Schema.String,
  ref: Schema.String,
  revoked: Schema.Boolean,
  version: Schema.Natural,
});
export type DocumentReference = typeof DocumentReference.Type;

const Commitment = Schema.Struct({
  // Set on acceptance and never recomputed; null while only suggested.
  dueOn: Schema.NullOr(Schema.String),
  id: Schema.String,
  itemId: Schema.String,
  referenceId: Schema.NullOr(Schema.String),
  referenceVersion: Schema.NullOr(Schema.Natural),
  status: Schema.Literals(["proposed", "accepted", "rejected", "cancelled"]),
});
export type Commitment = typeof Commitment.Type;

export const TravelState = Schema.Struct({
  commitments: Schema.Array(Commitment),
  items: Schema.Array(ChecklistItem),
  references: Schema.Array(DocumentReference),
  revision: Schema.Natural,
  trip: Schema.NullOr(Trip),
});
export type TravelState = typeof TravelState.Type;

export const emptyTravel: TravelState = {
  commitments: [],
  items: [],
  references: [],
  revision: 0,
  trip: null,
};

const base = {
  expectedRevision: Schema.Natural,
  scope: Schema.Literal("manual"),
};
const command = <const T extends string, F extends Schema.Struct.Fields>(
  type: T,
  fields: F
) => Schema.Struct({ ...base, ...fields, type: Schema.Literal(type) });

export const SetTrip = command("SetTrip", { departure: Leg, return: Leg });
export const AddItem = command("AddItem", {
  leadDays: LeadDays,
  title: text(160),
});
export const MarkItem = command("MarkItem", {
  done: Schema.Boolean,
  itemId: Schema.String,
});
export const AddReference = command("AddReference", {
  expiresOn: Schema.NullOr(CalendarDate),
  group: text(60),
  ref: OpaqueRef,
});
export const ReviseReference = command("ReviseReference", {
  expiresOn: Schema.NullOr(CalendarDate),
  referenceId: Schema.String,
});
export const RevokeReference = command("RevokeReference", {
  referenceId: Schema.String,
});
export const Propose = command("Propose", {
  itemId: Schema.String,
  referenceId: Schema.NullOr(Schema.String),
});
const decision = { commitmentId: Schema.String };
export const Accept = command("Accept", decision);
export const Reject = command("Reject", decision);
export const Cancel = command("Cancel", decision);

export const TravelCommand = Schema.Union([
  SetTrip,
  AddItem,
  MarkItem,
  AddReference,
  ReviseReference,
  RevokeReference,
  Propose,
  Accept,
  Reject,
  Cancel,
]);
export type TravelCommand = typeof TravelCommand.Type;

export type TravelRejection =
  | "out-of-scope"
  | "invalid"
  | "conflicting-version"
  | "invalid-time"
  | "return-before-departure"
  | "no-trip"
  | "duplicate"
  | "missing-evidence"
  | "revoked-evidence"
  | "changed-evidence"
  | "already-decided";
