import { Effect, Schema } from "effect";

import { InvalidDateError } from "./errors.ts";

const dayMs = 86_400_000;
const datePattern = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u;
const instantPattern =
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]{1,3})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])$/u;

const utcDate = (date: string) => new Date(`${date}T00:00:00.000Z`);

export const instantEpochMilliseconds = (instant: string): number =>
  new Date(instant).getTime();

export const formatCalendarDate = (date: Date): string =>
  date.toISOString().split("T")[0] ?? "";

export const CalendarDate = Schema.String.check(
  Schema.isPattern(datePattern),
  Schema.makeFilter((date) => {
    const parsed = utcDate(date);
    return (
      !date.startsWith("0000-") &&
      Number.isFinite(parsed.getTime()) &&
      formatCalendarDate(parsed) === date
    );
  })
).pipe(Schema.brand("CalendarDate"));
export type CalendarDate = typeof CalendarDate.Type;

export const parseCalendarDate = (date: string) =>
  Schema.decodeEffect(CalendarDate)(date).pipe(
    Effect.mapError(() => new InvalidDateError())
  );

export const Instant = Schema.String.check(
  Schema.isPattern(instantPattern),
  Schema.makeFilter(
    (instant) =>
      Schema.is(CalendarDate)(instant.slice(0, 10)) &&
      Number.isFinite(instantEpochMilliseconds(instant))
  )
);

export const addDays = (date: CalendarDate, days: number) =>
  Effect.suspend(() =>
    Number.isSafeInteger(days)
      ? fromEpoch(utcDate(date).getTime() + days * dayMs)
      : Effect.fail(new InvalidDateError())
  );

const fromEpoch = (epoch: number) => {
  const date = new Date(epoch);
  return Number.isFinite(date.getTime())
    ? parseCalendarDate(formatCalendarDate(date))
    : Effect.fail(new InvalidDateError());
};

export const addMonthsClamped = (date: CalendarDate, months: number) =>
  Effect.suspend(() => {
    if (!Number.isSafeInteger(months)) {
      return Effect.fail(new InvalidDateError());
    }
    const monthStart = utcDate(date);
    const day = monthStart.getUTCDate();
    monthStart.setUTCDate(1);
    const month = monthStart.getUTCMonth() + months;
    monthStart.setUTCMonth(month);
    const lastDay = utcDate(date);
    lastDay.setUTCDate(1);
    lastDay.setUTCMonth(month + 1, 0);
    return fromEpoch(
      monthStart.setUTCDate(Math.min(day, lastDay.getUTCDate()))
    );
  });

export const diffCalendarDays = (
  later: CalendarDate,
  earlier: CalendarDate
): number => (utcDate(later).getTime() - utcDate(earlier).getTime()) / dayMs;

const formatter = (timeZone: string) =>
  Effect.try({
    catch: () => new InvalidDateError(),
    try: () =>
      new Intl.DateTimeFormat("en", {
        calendar: "gregory",
        day: "2-digit",
        era: "short",
        month: "2-digit",
        numberingSystem: "latn",
        timeZone,
        year: "numeric",
      }),
  });

export const instantToCalendarDate = Effect.fnUntraced(function* (
  instant: string,
  timeZone: string
) {
  if (!Schema.is(Instant)(instant) || !timeZone || /^[+-]/u.test(timeZone)) {
    return yield* new InvalidDateError();
  }
  const format = yield* formatter(timeZone);
  const parts = format.formatToParts(instantEpochMilliseconds(instant));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value;
  if (get("era") !== "AD") {
    return yield* new InvalidDateError();
  }
  return yield* parseCalendarDate(
    `${get("year")?.padStart(4, "0")}-${get("month")}-${get("day")}`
  );
});
