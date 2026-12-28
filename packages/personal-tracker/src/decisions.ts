import { diffCalendarDays, instantEpochMilliseconds } from "./calendar.ts";
import type { CalendarDate } from "./calendar.ts";
import { priceSignal } from "./price.ts";
import type {
  DecisionCard,
  DecisionWarning,
  ItemStatus,
  ReminderReason,
  TrackerItem,
} from "./types.ts";

export interface Candidate {
  readonly reason: ReminderReason;
  readonly crossing?: number;
  readonly proposedAt?: string;
}

interface Decision {
  readonly fields: Pick<DecisionCard, "urgency" | "manualNextStep"> &
    Partial<DecisionCard>;
  readonly warnings: readonly DecisionWarning[];
  readonly candidate?: Candidate;
}

const dateDecision = (
  date: CalendarDate | undefined,
  today: CalendarDate,
  missing: DecisionWarning,
  next: string,
  reason: ReminderReason
): Decision => {
  if (date === undefined) {
    return {
      fields: {
        manualNextStep: "Check the evidence and enter the missing date.",
        urgency: "unknown",
      },
      warnings: [missing],
    };
  }
  const daysRemaining = diffCalendarDays(date, today);
  let urgency: DecisionCard["urgency"] = "upcoming";
  if (daysRemaining <= 0) {
    urgency = daysRemaining === 0 ? "due" : "overdue";
  }
  const fields = {
    daysRemaining,
    effectiveDate: date,
    manualNextStep: next,
    urgency,
  } as const;
  return daysRemaining > 0
    ? { fields, warnings: [] }
    : { candidate: { reason }, fields, warnings: [] };
};

type Details = TrackerItem["details"];

const renewalDecision = (
  details: Extract<Details, { kind: "renewal" }>,
  today: CalendarDate
): Decision => {
  const { noticeDate, renewalDate } = details;
  const notice = dateDecision(
    noticeDate,
    today,
    "missing_notice_date",
    "Check the terms and decide whether to give notice.",
    "renewal_notice"
  );
  const renewal = dateDecision(
    renewalDate,
    today,
    "missing_renewal_date",
    "Check the renewal terms and decide whether to renew.",
    "renewal_due"
  );
  const dates = {
    ...(noticeDate === undefined ? {} : { noticeDate }),
    ...(renewalDate === undefined ? {} : { renewalDate }),
  };
  if (
    noticeDate !== undefined &&
    renewalDate !== undefined &&
    noticeDate > renewalDate
  ) {
    return {
      fields: {
        ...dates,
        manualNextStep: "Check the terms and correct the conflicting dates.",
        urgency: "unknown",
      },
      warnings: ["notice_after_renewal"],
    };
  }
  const primary =
    noticeDate === undefined ||
    (renewalDate !== undefined && renewalDate <= today && noticeDate !== today)
      ? renewal
      : notice;
  return {
    ...primary,
    fields: { ...primary.fields, ...dates },
    warnings: [...notice.warnings, ...renewal.warnings],
  };
};

const priceDecision = (
  item: TrackerItem,
  details: Extract<Details, { kind: "price_watch" }>
): Decision => {
  const { latest, crossing, mismatch } = priceSignal(
    details.targetPrice,
    item.priceObservations
  );
  const prices = {
    targetPrice: details.targetPrice,
    ...(latest === undefined ? {} : { observedPrice: latest.price }),
  };
  const crossingObservation =
    crossing === undefined ? undefined : item.priceObservations[crossing];
  if (mismatch) {
    return {
      fields: {
        ...prices,
        manualNextStep: "Check the currency and record a comparable price.",
        urgency: "unknown",
      },
      warnings: ["currency_mismatch"],
    };
  }
  if (crossingObservation !== undefined && crossing !== undefined) {
    return {
      candidate: {
        crossing,
        proposedAt: crossingObservation.evidenceRef.recordedAt,
        reason: "price_crossing",
      },
      fields: {
        ...prices,
        manualNextStep: "Review the observed price and decide whether to act.",
        urgency: "target_reached",
      },
      warnings: [],
    };
  }
  return {
    fields: {
      ...prices,
      manualNextStep: "Record a price you have checked yourself.",
      urgency: latest === undefined ? "unknown" : "upcoming",
    },
    warnings: [],
  };
};

const refundDecision = (
  item: TrackerItem,
  details: Extract<Details, { kind: "refund" }>,
  today: CalendarDate
): Decision => {
  const amount =
    details.expectedAmount === undefined
      ? {}
      : { expectedRefund: details.expectedAmount };
  if (item.refundConfirmation !== undefined) {
    return {
      fields: {
        ...amount,
        manualNextStep: "Review the recorded refund confirmation if needed.",
        refundVerification: "owner_confirmed",
        urgency: "inactive",
      },
      warnings: [],
    };
  }
  const decision = dateDecision(
    details.expectedByDate,
    today,
    "missing_refund_date",
    "Check whether the refund arrived; record evidence before confirming.",
    "refund_follow_up"
  );
  return {
    ...decision,
    fields: { ...decision.fields, ...amount, refundVerification: "unverified" },
    warnings:
      decision.fields.urgency === "overdue"
        ? ["unverified_overdue"]
        : decision.warnings,
  };
};

const decide = (item: TrackerItem, today: CalendarDate): Decision => {
  const { details } = item;
  switch (details.kind) {
    case "renewal": {
      return renewalDecision(details, today);
    }
    case "price_watch": {
      return priceDecision(item, details);
    }
    case "return_cutoff": {
      return dateDecision(
        details.returnCutoffDate,
        today,
        "missing_return_cutoff",
        "Check the return terms and decide whether to return the item.",
        "return_due"
      );
    }
    case "refund": {
      return refundDecision(item, details, today);
    }
    default: {
      return dateDecision(
        details.expiryDate,
        today,
        "missing_warranty_expiry",
        "Check the warranty terms and decide whether to make a claim.",
        "warranty_due"
      );
    }
  }
};

const currentStatus = (item: TrackerItem, now: string): ItemStatus => {
  if (
    item.status === "snoozed" &&
    item.snoozedUntil !== undefined &&
    instantEpochMilliseconds(now) >= instantEpochMilliseconds(item.snoozedUntil)
  ) {
    return "open";
  }
  return item.status;
};

const createCard = (
  item: TrackerItem,
  decision: Decision,
  status: ItemStatus
): DecisionCard => {
  const evidenceRefs = [
    ...item.details.evidenceRefs,
    ...item.priceObservations.map((observation) => observation.evidenceRef),
  ];
  return {
    ...decision.fields,
    evidenceRefs,
    itemId: item.id,
    kind: item.details.kind,
    status,
    title: item.details.title,
    warnings:
      evidenceRefs.length === 0
        ? [...decision.warnings, "missing_evidence"]
        : decision.warnings,
    ...(status === "closed"
      ? {
          manualNextStep: "No action; this item is closed.",
          urgency: "inactive",
        }
      : {}),
  };
};

export const evaluateItem = (
  item: TrackerItem,
  today: CalendarDate,
  now: string
) => {
  const decision = decide(item, today);
  return {
    candidate: decision.candidate,
    card: createCard(item, decision, currentStatus(item, now)),
  };
};
