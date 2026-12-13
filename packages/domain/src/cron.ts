import { Schema } from "effect";

// The grammar Kubernetes' cron parser accepts: five space-separated fields
// (minute hour day-of-month month day-of-week), each a comma list of `*`,
// `n`, or `a-b`, with an optional `/step`, and names for month and weekday.
// Macros like @daily are a different syntax the controller refuses, so they
// stay out. Keeping this as one schema means every boundary that carries a
// CronJob schedule rejects a malformed one with an issue instead of passing a
// string the controller would reject later.
interface CronField {
  readonly max: number;
  readonly min: number;
  // names[i] stands for min + i.
  readonly names?: readonly string[];
}

const FIELDS: readonly CronField[] = [
  { max: 59, min: 0 },
  { max: 23, min: 0 },
  { max: 31, min: 1 },
  {
    max: 12,
    min: 1,
    names: [
      "JAN",
      "FEB",
      "MAR",
      "APR",
      "MAY",
      "JUN",
      "JUL",
      "AUG",
      "SEP",
      "OCT",
      "NOV",
      "DEC",
    ],
  },
  {
    max: 6,
    min: 0,
    names: ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"],
  },
];

const valueOf = (token: string, field: CronField): number | null => {
  const named = field.names?.indexOf(token.toUpperCase()) ?? -1;
  let n = Number.NaN;
  if (named !== -1) {
    n = field.min + named;
  } else if (/^\d{1,2}$/u.test(token)) {
    n = Number(token);
  }
  return n >= field.min && n <= field.max ? n : null;
};

const validItem = (item: string, field: CronField): boolean => {
  const [range = "", step, ...extra] = item.split("/");
  if (extra.length > 0) {
    return false;
  }
  if (step !== undefined && !(/^\d{1,2}$/u.test(step) && Number(step) > 0)) {
    return false;
  }
  if (range === "*") {
    return true;
  }
  const [lo = "", hi, ...more] = range.split("-");
  const from = valueOf(lo, field);
  if (from === null || more.length > 0) {
    return false;
  }
  if (hi === undefined) {
    return true;
  }
  const to = valueOf(hi, field);
  return to !== null && from <= to;
};

// The predicate the schema wraps. It is exported so a caller that only needs
// a yes/no answer (a form hint before a decode) does not have to build a
// Schema issue, while the schema remains the boundary every decoded value
// crosses.
export const validCronSchedule = (schedule: string): boolean => {
  const fields = schedule.trim().split(/\s+/u);
  return (
    fields.length === FIELDS.length &&
    fields.every((value, i) => {
      const field = FIELDS[i];
      return (
        field !== undefined &&
        value.split(",").every((item) => validItem(item, field))
      );
    })
  );
};

export const CronSchedule = Schema.String.check(
  Schema.makeFilter((schedule: string) => validCronSchedule(schedule), {
    expected: "a five-field cron schedule",
  })
);
export type CronSchedule = typeof CronSchedule.Type;
