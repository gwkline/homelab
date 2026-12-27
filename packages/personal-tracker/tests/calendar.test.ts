import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import {
  addDays,
  addMonthsClamped,
  diffCalendarDays,
  instantToCalendarDate,
  parseCalendarDate,
} from "../src/index.ts";

it.effect(
  "clamps month-end in leap and non-leap years and supports negative shifts",
  () =>
    Effect.gen(function* () {
      const jan = yield* parseCalendarDate("2027-01-31");
      const leapJan = yield* parseCalendarDate("2028-01-31");
      const leapMar = yield* parseCalendarDate("2028-03-31");
      expect(yield* addMonthsClamped(jan, 1)).toBe("2027-02-28");
      expect(yield* addMonthsClamped(leapJan, 1)).toBe("2028-02-29");
      expect(yield* addMonthsClamped(leapMar, -1)).toBe("2028-02-29");
      expect(yield* addDays(leapJan, 29)).toBe("2028-02-29");
      expect((yield* Effect.flip(parseCalendarDate("2027-02-29")))._tag).toBe(
        "InvalidDateError"
      );
    })
);

it.effect(
  "counts local days across DST rather than dividing elapsed instant time",
  () =>
    Effect.gen(function* () {
      const local = (instant: string) =>
        instantToCalendarDate(instant, "America/New_York");
      const beforeSpring = yield* local("2028-03-12T04:59:59Z");
      const afterSpring = yield* local("2028-03-13T04:00:00Z");
      expect(beforeSpring).toBe("2028-03-11");
      expect(afterSpring).toBe("2028-03-13");
      expect(diffCalendarDays(afterSpring, beforeSpring)).toBe(2);
      expect(yield* local("2028-03-13T03:59:59Z")).toBe("2028-03-12");
      expect(yield* local("2028-11-05T05:30:00Z")).toBe("2028-11-05");
      expect(yield* local("2028-11-05T06:30:00Z")).toBe("2028-11-05");
      expect(yield* local("2028-11-06T04:59:59Z")).toBe("2028-11-05");
      expect(yield* local("2028-11-06T05:00:00Z")).toBe("2028-11-06");
      expect((yield* Effect.flip(local("2028-03-12T12:00:00")))._tag).toBe(
        "InvalidDateError"
      );
      expect(
        (yield* Effect.flip(
          instantToCalendarDate("2028-03-12T12:00:00Z", "Not/A_Zone")
        ))._tag
      ).toBe("InvalidDateError");
    })
);
