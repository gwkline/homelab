import { TrackerItem } from "@homelab/personal-tracker/types";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Mutation, Problem } from "./records-client.ts";
import { FieldEdit, Fields } from "./records-view.ts";

export const trackerKinds = [
  "renewal",
  "price_watch",
  "return_cutoff",
  "refund",
  "warranty",
] as const;
const Kind = Schema.Literals(trackerKinds);

const Money = Schema.Struct({
  amountMinor: Schema.Natural,
  currency: Schema.String,
});
const Card = Schema.Struct({
  effectiveDate: Schema.optionalKey(Schema.String),
  expectedRefund: Schema.optionalKey(Money),
  itemId: Schema.String,
  manualNextStep: Schema.String,
  noticeDate: Schema.optionalKey(Schema.String),
  observedPrice: Schema.optionalKey(Money),
  refundVerification: Schema.optionalKey(
    Schema.Literals(["unverified", "owner_confirmed"])
  ),
  renewalDate: Schema.optionalKey(Schema.String),
  status: Schema.Literals(["open", "snoozed", "closed"]),
  targetPrice: Schema.optionalKey(Money),
  title: Schema.String,
  urgency: Schema.Literals([
    "unknown",
    "upcoming",
    "due",
    "overdue",
    "target_reached",
    "inactive",
  ]),
  warnings: Schema.Array(Schema.String),
});
export type Card = typeof Card.Type;

export const decisionGroups = [
  ["renewals", "Renewals"],
  ["priceWatches", "Price watches"],
  ["returnCutoffs", "Return cutoffs"],
  ["outstandingRefunds", "Outstanding refunds"],
  ["warranties", "Warranties"],
] as const;

const Cards = Schema.Array(Card);
export const Decisions = Schema.Struct({
  outgoingActionsCount: Schema.Literal(0),
  outstandingRefunds: Cards,
  priceWatches: Cards,
  proposedReminders: Schema.Array(
    Schema.Struct({
      eventKey: Schema.String,
      itemId: Schema.String,
      manualNextStep: Schema.String,
      outgoingAction: Schema.Literal("none"),
      proposedAt: Schema.String,
      reason: Schema.String,
    })
  ),
  renewals: Cards,
  returnCutoffs: Cards,
  warranties: Cards,
});
export const TrackerData = Schema.Struct({
  decisions: Decisions,
  items: Schema.Array(TrackerItem),
});
export type TrackerData = typeof TrackerData.Type;

export const Model = Schema.Struct({
  action: Fields,
  busy: Schema.Boolean,
  confirmingClose: Schema.Boolean,
  data: Schema.NullOr(TrackerData),
  draft: Fields,
  draftKey: Schema.NullOr(Schema.String),
  kind: Kind,
  problem: Schema.NullOr(Problem),
  selected: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  ActionEdited: FieldEdit,
  CloseToggled: {},
  Closed: {},
  Created: {},
  DraftEdited: FieldEdit,
  Failed: { problem: Problem },
  Inspected: { id: Schema.String },
  Invalid: {},
  KindPicked: { kind: Kind },
  Loaded: { data: TrackerData },
  Mutated: { created: Schema.Boolean },
  MutationRequested: { mutation: Mutation },
  Refreshed: {},
});
export type Message = typeof Message.Type;
