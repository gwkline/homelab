// SP-27's contract: the formatters never read the clock, never clamp a
// reading into a zero, and every parse/format pair round-trips. The
// property loops are hand-rolled generators — seeded, so a failure
// reproduces from the printed index.
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert, describe } from "vitest";

import type { FormatError } from "../src/format/format.ts";
import {
  formatAge,
  formatBytes,
  formatClock,
  formatCores,
  formatCount,
  formatDuration,
  formatPercent,
  parseBytes,
} from "../src/format/format.ts";

// A tiny seeded generator: the same seed walks the same numbers. The
// multiplier recursion stays in safe-integer range, so no bit
// operators ride in the test.
const generator = (seed: number) => {
  let state = Math.abs(Math.floor(seed * 1e9)) % 1e9;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 1e9;
    return state / 1e9;
  };
};

// The generated values, so tests iterate a list — no callback shape
// for lint to mistake for control flow.
const seededValues = (n: number, seed: number): number[] => {
  const next = generator(seed);
  return Array.from({ length: n }, () => next());
};

const expectOk = <A>(effect: Effect.Effect<A, FormatError>): A => {
  // slop: a test sink reading a pure formatter's exit, not a program
  const exit = Effect.runSync(Effect.exit(effect));
  if (exit._tag !== "Success") {
    assert.fail(`expected success, got ${JSON.stringify(exit)}`);
  }
  return exit.value;
};

const expectRefused = (effect: Effect.Effect<unknown, FormatError>): void => {
  // slop: a test sink reading a pure formatter's exit, not a program
  const exit = Effect.runSync(Effect.exit(effect));
  if (exit._tag !== "Failure") {
    assert.fail(`expected refusal, got ${JSON.stringify(exit)}`);
  }
};

describe("bytes", () => {
  it("round-trips through its own parser for generated sizes", () => {
    for (const t of seededValues(200, 7)) {
      const bytes = Math.floor(t * 10 ** 13);
      const printed = expectOk(formatBytes(bytes));
      const back = expectOk(parseBytes(printed));
      // The printed precision is one decimal, so the round-trip holds
      // to a tenth of the printed unit. A B-unit string carries no
      // rounding at all, so its tolerance is the full byte.
      // slop: the B case's tolerance is exactness, not a clamp
      const tolerance = printed.endsWith(" B") ? 0 : UNIT_TO_0(printed) / 10;
      assert.ok(
        Math.abs(back - bytes) <= tolerance,
        `${bytes} -> "${printed}" -> ${back}`
      );
    }
  });

  it("refuses negative bytes and unparsable strings", () => {
    expectRefused(formatBytes(-1));
    expectRefused(parseBytes("lots"));
  });
});

// The unit scale of a printed byte string, for the tolerance check.
const UNIT_TO_0 = (printed: string): number => {
  const unit =
    / (?<unit>B|KiB|MiB|GiB|TiB|PiB)$/u.exec(printed)?.groups?.unit ?? "B";
  return 1024 ** ["B", "KiB", "MiB", "GiB", "TiB", "PiB"].indexOf(unit);
};

describe("cores and percent", () => {
  it("refuse impossible values, print honest ones", () => {
    expectRefused(formatCores(0));
    expectRefused(formatPercent(-0.1));
    expectRefused(formatPercent(100.1));
    assert.equal(expectOk(formatCores(4)), "4 cores");
    assert.equal(expectOk(formatCores(16)), "16.0 cores");
    assert.equal(expectOk(formatPercent(47.25)), "47.3%");
  });
});

describe("duration and age", () => {
  it("steps seconds, minutes, hours, days", () => {
    assert.equal(expectOk(formatDuration(5e3)), "5s");
    assert.equal(expectOk(formatDuration(90_000)), "1m");
    assert.equal(expectOk(formatDuration(7_540_000)), "2h 5m");
    assert.equal(expectOk(formatDuration(90_000_000)), "1d");
    expectRefused(formatDuration(-1));
  });

  it("age measures against the caller's as-of, never the clock", () => {
    assert.equal(expectOk(formatAge("2026-12-08T09:00:00Z", null)), "—");
    assert.equal(
      expectOk(formatAge("2026-12-08T09:00:00Z", "2026-12-08T10:30:00Z")),
      "1h 30m"
    );
    expectRefused(formatAge("2026-12-08T09:00:00Z", "2026-12-07T09:00:00Z"));
  });

  it("refuses generated backwards ages", () => {
    for (const t of seededValues(100, 11)) {
      const day = Math.floor(t * 28);
      const at = new Date(Date.UTC(2026, 11, 8 + day)).toISOString();
      const before = new Date(Date.UTC(2026, 11, 8 + day - 1)).toISOString();
      expectRefused(formatAge(at, before));
    }
  });
});

describe("clock and counts", () => {
  it("prints a locale clock and separated counts, refusing non-counts", () => {
    const clock = expectOk(formatClock("2026-12-08T10:00:00Z"));
    assert.match(clock, /^\d{1,2}:\d{2}/u);
    expectRefused(formatClock("never"));
    assert.equal(expectOk(formatCount(1_234_567)), "1,234,567");
    expectRefused(formatCount(-1));
    expectRefused(formatCount(1.5));
  });
});
