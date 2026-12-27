// Calendar arithmetic for trips that cross time zones. Preparation and expiry
// compare calendar dates where the traveller is; only leg order needs instants.
import { DateTime, Option } from "effect";

interface Leg {
  readonly local: string;
  readonly zone: string;
}

export const isCalendarDate = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
  Option.exists(
    DateTime.make(value),
    (date) => DateTime.formatIsoDate(date) === value
  );

// Null for an unknown zone or a wall-clock time that a clock change skips or
// repeats, rather than silently moving the owner's flight.
export const legInstant = ({ local, zone }: Leg): number | null => {
  if (
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/u.test(local) ||
    !isCalendarDate(local.slice(0, 10)) ||
    Option.isNone(DateTime.zoneMakeNamed(zone))
  ) {
    return null;
  }
  return Option.match(
    DateTime.makeZoned(`${local}:00Z`, {
      adjustForTimeZone: true,
      disambiguation: "reject",
      timeZone: zone,
    }),
    { onNone: () => null, onSome: (zoned) => zoned.epochMilliseconds }
  );
};

export const preparationDate = (
  trip: { readonly departure: Leg },
  leadDays: number
): string =>
  DateTime.formatIsoDate(
    DateTime.subtract(DateTime.makeUnsafe(trip.departure.local.slice(0, 10)), {
      days: leadDays,
    })
  );

export type ExpiryStatus =
  | "no-expiry"
  | "no-trip"
  | "expired-before-departure"
  | "expires-during-trip"
  | "valid-through-return";

export const expiryStatus = (
  trip: { readonly departure: Leg; readonly return: Leg } | null,
  expiresOn: string | null
): ExpiryStatus => {
  if (expiresOn === null) {
    return "no-expiry";
  }
  if (trip === null) {
    return "no-trip";
  }
  if (expiresOn < trip.departure.local.slice(0, 10)) {
    return "expired-before-departure";
  }
  return expiresOn <= trip.return.local.slice(0, 10)
    ? "expires-during-trip"
    : "valid-through-return";
};
