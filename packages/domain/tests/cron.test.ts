import { it } from "@effect/vitest";
import { Arbitrary, Result, Schema } from "effect";
import { assert } from "vitest";

import { CronSchedule, validCronSchedule } from "../src/cron.ts";

const decode = Schema.decodeUnknownResult(CronSchedule);
const encode = Schema.encodeSync(CronSchedule);

// Characterises the cron grammar the controller accepts: each case names the
// rule it pins, so the schema can never quietly widen or narrow what the
// cluster will run.
const accepted = [
  ["0 0 * * *", "every field at its lowest star form"],
  ["*/5 * * * *", "a step over the whole minute range"],
  ["0-59/15 0-23/2 1-31 1-12 0-6", "every field as an open range with a step"],
  ["5,10,15 * * * *", "a comma list of bare numbers"],
  ["0 0 1 JAN *", "month as a name"],
  ["0 0 * * MON-FRI", "day of week as a name range"],
  ["0 0 1 jan mon", "names are case-insensitive"],
  ["0 0 1 JAN/2 *", "a step after a named month"],
  ["59 23 31 12 6", "every field at its maximum"],
  ["0 0 * * SUN", "Sunday as a name"],
  ["  0   0  *  *  *  ", "leading and repeated whitespace"],
  ["0\t0\t1\t1\t0", "tabs separate fields like spaces"],
  ["0 0 1 12 6", "December and the last day of week"],
] as const;

const rejected = [
  ["@daily", "macros are not the five-field grammar"],
  ["@hourly", "macros are not the five-field grammar"],
  ["", "no fields at all"],
  ["0 0 * *", "four fields"],
  ["0 0 * * * *", "six fields"],
  ["60 * * * *", "minute above 59"],
  ["0 24 * * *", "hour above 23"],
  ["0 0 0 * *", "day of month below 1"],
  ["0 0 32 * *", "day of month above 31"],
  ["0 0 * 0 *", "month below 1"],
  ["0 0 * 13 *", "month above 12"],
  ["0 0 * * 7", "day of week above 6"],
  ["*/0 * * * *", "a zero step"],
  ["*/-1 * * * *", "a negative step"],
  ["*/100 * * * *", "a three-digit step is outside the grammar"],
  ["059 * * * *", "a three-digit value is outside the grammar"],
  ["1-5-10 * * * *", "two dashes in one range"],
  ["5-1 * * * *", "a descending range"],
  ["FRI-MON * * * *", "a descending named range"],
  ["1/2/3 * * * *", "two slashes in one item"],
  ["a * * * *", "a non-numeric minute"],
  ["-1 * * * *", "a negative minute"],
  ["1.5 * * * *", "a fractional minute"],
  ["0 0 1 FOO *", "an unknown month name"],
  ["0 0 * * BAR", "an unknown day name"],
  ["0,,1 * * * *", "an empty item in a list"],
  ["0 0 1 1 0,", "a trailing comma leaves an empty item"],
] as const;

it("accepts the schedules the controller accepts", () => {
  for (const [schedule, why] of accepted) {
    assert.isTrue(validCronSchedule(schedule), `${why}: ${schedule}`);
    assert.deepEqual(
      Result.getOrThrow(decode(schedule)),
      schedule,
      `${why}: ${schedule}`
    );
  }
});

it("rejects the schedules the controller rejects", () => {
  for (const [schedule, why] of rejected) {
    assert.isFalse(validCronSchedule(schedule), `${why}: ${schedule}`);
    assert.isTrue(Result.isFailure(decode(schedule)), `${why}: ${schedule}`);
  }
});

it("names the expected grammar when a schedule does not decode", () => {
  const failure = decode("@daily");
  assert.isTrue(Result.isFailure(failure));
  if (Result.isFailure(failure)) {
    assert.include(failure.failure.message, "a five-field cron schedule");
  }
});

// Every shape of a field the grammar allows, so generated schedules cover
// steps, ranges, lists and names in every position, not just the fixtures.
const choose = (values: readonly string[]): Arbitrary.Arbitrary<string> =>
  Arbitrary.schema(Schema.Literals(values));

const validSchedules = Arbitrary.all([
  choose(["*", "0", "5", "59", "0-59", "1-30", "*/2", "*/15", "0,15,30,45"]),
  choose(["*", "0", "23", "0-23", "2-20/3", "1,6,12,18"]),
  choose(["*", "1", "31", "1-31", "1-15/2", "1,15,31"]),
  choose(["*", "1", "12", "JAN", "dec", "1-12", "JAN-JUN", "JAN/2", "1,6,12"]),
  choose(["*", "0", "6", "SUN", "fri", "0-6", "MON-FRI", "0-6/2", "1,3,5"]),
]).pipe(Arbitrary.map((fields) => fields.join(" ")));

it.prop(
  "every schedule built from field tokens decodes unchanged",
  [validSchedules],
  ([schedule]) => {
    const decoded = decode(schedule);
    assert.isTrue(Result.isSuccess(decoded), schedule);
    assert.equal(Result.getOrThrow(decoded), schedule);
    assert.equal(encode(schedule), schedule);
  }
);

it.prop(
  "the schema accepts a string exactly when the predicate does",
  [Schema.String],
  ([schedule]) => {
    assert.equal(
      Result.isSuccess(decode(schedule)),
      validCronSchedule(schedule)
    );
  }
);
