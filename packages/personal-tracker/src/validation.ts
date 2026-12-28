import { Effect, Schema } from "effect";

import { CalendarDate } from "./calendar.ts";
import {
  InvalidAmountError,
  InvalidDateError,
  InvalidInputError,
  WrongItemKindError,
} from "./errors.ts";
import {
  ItemDatePatch,
  ItemDetails,
  Money,
  PriceObservation,
} from "./types.ts";
import type { AddItem, TrackerItem } from "./types.ts";

const datesFor = (input: AddItem): readonly (string | undefined)[] => {
  switch (input.kind) {
    case "renewal": {
      return [input.noticeDate, input.renewalDate];
    }
    case "return_cutoff": {
      return [input.returnCutoffDate];
    }
    case "refund": {
      return [input.expectedByDate];
    }
    case "warranty": {
      return [input.expiryDate];
    }
    default: {
      return [];
    }
  }
};

const isCalendarDate = Schema.is(CalendarDate);
const isMoney = Schema.is(Money);
const parseItem = Schema.decodeEffect(ItemDetails);
const parseObservation = Schema.decodeEffect(PriceObservation);
const parseDatePatch = Schema.decodeEffect(ItemDatePatch, {
  onExcessProperty: "error",
});

export const updateDates = Effect.fnUntraced(function* (
  details: TrackerItem["details"],
  patch: ItemDatePatch
) {
  if (details.kind !== patch.kind) {
    return yield* new WrongItemKindError();
  }
  const dates = yield* parseDatePatch(patch).pipe(
    Effect.mapError(() => new InvalidDateError())
  );
  const current = new Map(Object.entries(details));
  if (
    Object.entries(dates).every(([key, value]) => current.get(key) === value)
  ) {
    return details;
  }
  return yield* parseItem({
    ...details,
    ...dates,
  }).pipe(Effect.mapError(() => new InvalidInputError()));
});

export const validateItem = Effect.fnUntraced(function* (input: AddItem) {
  if (
    datesFor(input).some((date) => date !== undefined && !isCalendarDate(date))
  ) {
    return yield* new InvalidDateError();
  }
  if (input.kind === "price_watch" && !isMoney(input.targetPrice)) {
    return yield* new InvalidAmountError();
  }
  if (
    input.kind === "refund" &&
    input.expectedAmount !== undefined &&
    !isMoney(input.expectedAmount)
  ) {
    return yield* new InvalidAmountError();
  }
  return yield* parseItem(input).pipe(
    Effect.mapError(() => new InvalidInputError())
  );
});

export const validateObservation = Effect.fnUntraced(function* (
  input: PriceObservation
) {
  if (!isMoney(input.price)) {
    return yield* new InvalidAmountError();
  }
  return yield* parseObservation(input).pipe(
    Effect.mapError(() => new InvalidInputError())
  );
});

export const sameObservation = (
  first: PriceObservation,
  second: PriceObservation
): boolean =>
  first.price.amountMinor === second.price.amountMinor &&
  first.price.currency === second.price.currency &&
  first.evidenceRef.id === second.evidenceRef.id &&
  first.evidenceRef.label === second.evidenceRef.label &&
  first.evidenceRef.recordedAt === second.evidenceRef.recordedAt &&
  first.evidenceRef.note === second.evidenceRef.note;
