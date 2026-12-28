import { Effect, Schema } from "effect";

import { CalendarDate, Instant } from "./calendar.ts";

export const NonBlank = Schema.String.check(
  Schema.makeFilter((value) => Boolean(value.trim()))
);
export const Money = Schema.Struct({
  amountMinor: Schema.Natural.check(
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
  ),
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/u)),
});
export type Money = typeof Money.Type;

export const EvidenceRef = Schema.Struct({
  id: NonBlank,
  label: NonBlank,
  note: Schema.optionalKey(Schema.String),
  recordedAt: Instant,
});
export type EvidenceRef = typeof EvidenceRef.Type;

const itemFields = {
  dedupeKey: NonBlank,
  evidenceRefs: Schema.Array(EvidenceRef),
  title: NonBlank,
};

const renewalDates = {
  noticeDate: Schema.optionalKey(CalendarDate),
  renewalDate: Schema.optionalKey(CalendarDate),
};
const returnDates = { returnCutoffDate: Schema.optionalKey(CalendarDate) };
const refundDates = { expectedByDate: Schema.optionalKey(CalendarDate) };
const warrantyDates = { expiryDate: Schema.optionalKey(CalendarDate) };

export const ItemDetails = Schema.Union([
  Schema.Struct({
    ...itemFields,
    ...renewalDates,
    kind: Schema.Literal("renewal"),
  }),
  Schema.Struct({
    ...itemFields,
    kind: Schema.Literal("price_watch"),
    targetPrice: Money,
  }),
  Schema.Struct({
    ...itemFields,
    ...returnDates,
    kind: Schema.Literal("return_cutoff"),
  }),
  Schema.Struct({
    ...itemFields,
    ...refundDates,
    expectedAmount: Schema.optionalKey(Money),
    kind: Schema.Literal("refund"),
  }),
  Schema.Struct({
    ...itemFields,
    ...warrantyDates,
    kind: Schema.Literal("warranty"),
  }),
]);
export type AddItem = typeof ItemDetails.Encoded;
export type TrackerKind = AddItem["kind"];

export const ItemDatePatch = Schema.Union([
  Schema.Struct({ ...renewalDates, kind: Schema.Literal("renewal") }),
  Schema.Struct({ ...returnDates, kind: Schema.Literal("return_cutoff") }),
  Schema.Struct({ ...refundDates, kind: Schema.Literal("refund") }),
  Schema.Struct({ ...warrantyDates, kind: Schema.Literal("warranty") }),
]);
export type ItemDatePatch = typeof ItemDatePatch.Encoded;

export const PriceObservation = Schema.Struct({
  evidenceRef: EvidenceRef,
  observationId: NonBlank,
  price: Money,
});
export type PriceObservation = typeof PriceObservation.Type;

export const ItemStatus = Schema.Literals(["open", "snoozed", "closed"]);
export type ItemStatus = typeof ItemStatus.Type;
export type RefundVerificationState = "unverified" | "owner_confirmed";

export const TrackerItem = Schema.Struct({
  details: ItemDetails,
  id: NonBlank,
  priceObservations: Schema.Array(PriceObservation),
  refundConfirmation: Schema.optionalKey(EvidenceRef),
  revision: Schema.Natural.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(0))
  ),
  snoozedUntil: Schema.optionalKey(Instant),
  status: ItemStatus,
});
export type TrackerItem = typeof TrackerItem.Type;

export type DecisionWarning =
  | "missing_evidence"
  | "missing_notice_date"
  | "missing_renewal_date"
  | "notice_after_renewal"
  | "missing_return_cutoff"
  | "missing_refund_date"
  | "missing_warranty_expiry"
  | "currency_mismatch"
  | "unverified_overdue";

export type ReminderReason =
  | "renewal_notice"
  | "renewal_due"
  | "price_crossing"
  | "return_due"
  | "refund_follow_up"
  | "warranty_due";

export interface ProposedReminder {
  readonly eventKey: string;
  readonly opaqueRef: string;
  readonly itemId: string;
  readonly kind: TrackerKind;
  readonly reason: ReminderReason;
  readonly proposedAt: string;
  readonly manualNextStep: string;
  readonly outgoingAction: "none";
}

export interface DecisionCard {
  readonly itemId: string;
  readonly kind: TrackerKind;
  readonly title: string;
  readonly status: ItemStatus;
  readonly urgency:
    | "unknown"
    | "upcoming"
    | "due"
    | "overdue"
    | "target_reached"
    | "inactive";
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly manualNextStep: string;
  readonly warnings: readonly DecisionWarning[];
  readonly effectiveDate?: CalendarDate;
  readonly daysRemaining?: number;
  readonly noticeDate?: CalendarDate;
  readonly renewalDate?: CalendarDate;
  readonly targetPrice?: Money;
  readonly observedPrice?: Money;
  readonly expectedRefund?: Money;
  readonly refundVerification?: RefundVerificationState;
}

export interface TrackerDecisionView {
  readonly renewals: readonly DecisionCard[];
  readonly priceWatches: readonly DecisionCard[];
  readonly returnCutoffs: readonly DecisionCard[];
  readonly outstandingRefunds: readonly DecisionCard[];
  readonly warranties: readonly DecisionCard[];
  readonly proposedReminders: readonly ProposedReminder[];
  readonly outgoingActionsCount: 0;
}
