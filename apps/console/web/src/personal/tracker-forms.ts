import type {
  AddItem,
  EvidenceRef,
  ItemDatePatch,
  Money,
  TrackerItem,
  TrackerKind,
} from "@homelab/personal-tracker/types";
import { DateTime } from "effect";

import { field } from "./records-view.ts";
import type { Fields, FieldSpec } from "./records-view.ts";

export const kindLabels = {
  price_watch: "Price watch",
  refund: "Refund",
  renewal: "Renewal",
  return_cutoff: "Return cutoff",
  warranty: "Warranty",
} satisfies Record<TrackerKind, string>;

const dates = {
  refund: [["expectedByDate", "Expected by (YYYY-MM-DD)"]],
  renewal: [
    ["noticeDate", "Notice date (YYYY-MM-DD)"],
    ["renewalDate", "Renewal date (YYYY-MM-DD)"],
  ],
  return_cutoff: [["returnCutoffDate", "Return cutoff (YYYY-MM-DD)"]],
  warranty: [["expiryDate", "Warranty expiry (YYYY-MM-DD)"]],
} as const satisfies Record<ItemDatePatch["kind"], readonly FieldSpec[]>;

export const dateFields = (kind: ItemDatePatch["kind"]) => dates[kind];
export const moneyFields = (label: string): readonly FieldSpec[] => [
  ["amount", label],
  ["currency", "Currency (three-letter code)"],
];
export const evidenceField = [
  "evidence",
  "Evidence reference or label",
] as const;

const kindFields = (kind: TrackerKind): readonly FieldSpec[] => {
  if (kind === "price_watch") {
    return moneyFields("Target price (minor units, e.g. cents)");
  }
  if (kind === "refund") {
    return [
      ...dateFields(kind),
      ...moneyFields("Expected refund (optional, minor units)"),
    ];
  }
  return dateFields(kind);
};

export const createFields = (kind: TrackerKind): readonly FieldSpec[] => [
  ["title", "Title"],
  ["evidence", "Evidence reference or label (optional)"],
  ...kindFields(kind),
];

export const moneyLabel = ({ amountMinor, currency }: Money) =>
  `${amountMinor.toLocaleString()} minor units (${currency})`;

export const moneyFrom = (values: Fields): Money | null => {
  const amount = field(values, "amount");
  const amountMinor = Number(amount);
  const currency = field(values, "currency").toUpperCase();
  return /^[0-9]+$/u.test(amount) &&
    Number.isSafeInteger(amountMinor) &&
    /^[A-Z]{3}$/u.test(currency)
    ? { amountMinor, currency }
    : null;
};

export const manualEvidence = (label: string, id: string): EvidenceRef => ({
  id,
  label,
  recordedAt: DateTime.formatIso(DateTime.nowUnsafe()),
});

export const datePatch = (
  kind: ItemDatePatch["kind"],
  values: Fields
): ItemDatePatch => ({
  kind,
  ...Object.fromEntries(
    dateFields(kind).flatMap(([key]) => {
      const value = field(values, key);
      return value ? [[key, value]] : [];
    })
  ),
});

export const trackerDraft = (
  kind: TrackerKind,
  values: Fields,
  dedupeKey: string
): AddItem | null => {
  const title = field(values, "title");
  if (!title) {
    return null;
  }
  const label = field(values, "evidence");
  const base = {
    dedupeKey,
    evidenceRefs: label ? [manualEvidence(label, dedupeKey)] : [],
    title,
  };
  if (kind === "price_watch") {
    const targetPrice = moneyFrom(values);
    return targetPrice === null ? null : { ...base, kind, targetPrice };
  }
  const patch = datePatch(kind, values);
  if (
    patch.kind === "refund" &&
    (field(values, "amount") || field(values, "currency"))
  ) {
    const expectedAmount = moneyFrom(values);
    return expectedAmount === null
      ? null
      : { ...base, ...patch, expectedAmount };
  }
  return { ...base, ...patch };
};

export const storedDates = (details: TrackerItem["details"]): Fields => {
  switch (details.kind) {
    case "price_watch": {
      return {};
    }
    case "refund": {
      return { expectedByDate: details.expectedByDate ?? "" };
    }
    case "renewal": {
      return {
        noticeDate: details.noticeDate ?? "",
        renewalDate: details.renewalDate ?? "",
      };
    }
    case "return_cutoff": {
      return { returnCutoffDate: details.returnCutoffDate ?? "" };
    }
    default: {
      return { expiryDate: details.expiryDate ?? "" };
    }
  }
};

export const initialAction = ({
  details,
  snoozedUntil,
}: TrackerItem): Fields => ({
  until: snoozedUntil ?? "",
  ...(details.kind === "price_watch"
    ? { currency: details.targetPrice.currency }
    : storedDates(details)),
});
