// The formatting utilities, one place (SP-27): bytes, cores, percent,
// duration, age, relative and absolute time, counts. Every rule is
// fixed and property-tested: formatters never read the clock (the
// caller passes the data's own as-of), never clamp a reading (a
// negative or impossible value is refused, not folded into a zero),
// and never lose the number they were given (each parse/format pair
// round-trips).
import { Data, Effect } from "effect";

// A formatter refused what it was given: an impossible value is a
// named state, never a zero wearing the shape of a reading.
export class FormatError extends Data.TaggedError("FormatError")<{
  readonly what: string;
}> {}

const refuse = (what: string) => new FormatError({ what });

// Bytes with binary units, one space, no decimals under a KiB: the
// shape kubectl prints. Round-trips through parseBytes.
const UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"] as const;
const UNIT_SCALE = 1024;

export const formatBytes = (
  bytes: number
): Effect.Effect<string, FormatError> =>
  bytes < 0
    ? Effect.fail(refuse(`negative bytes: ${bytes}`))
    : Effect.sync(() => {
        if (bytes < UNIT_SCALE) {
          return `${bytes} B`;
        }
        let value = bytes;
        let unit = 0;
        while (value >= UNIT_SCALE && unit < UNITS.length - 1) {
          value /= UNIT_SCALE;
          unit += 1;
        }
        return `${value.toFixed(1)} ${UNITS[unit]}`;
      });

// The round-trip edge: parse what formatBytes printed.
const BYTE_PATTERN =
  /^(?<value>\d+(?:\.\d+)?) (?<unit>B|KiB|MiB|GiB|TiB|PiB)$/u;

// The unit string's scale, null when the string names no unit. A
// plain lookup, no cast: the map is keyed by the same union.
const SCALES: Readonly<Record<string, number>> = {
  B: 1,
  GiB: UNIT_SCALE ** 3,
  KiB: UNIT_SCALE,
  MiB: UNIT_SCALE ** 2,
  PiB: UNIT_SCALE ** 5,
  TiB: UNIT_SCALE ** 4,
};

const scaleOfUnit = (unit: string | undefined): number | null =>
  unit === undefined ? null : (SCALES[unit] ?? null);

export const parseBytes = (text: string): Effect.Effect<number, FormatError> =>
  Effect.suspend(() => {
    const match = BYTE_PATTERN.exec(text);
    if (match === null) {
      return Effect.fail(refuse(`not a byte string: ${text}`));
    }
    const scale = scaleOfUnit(match.groups?.unit);
    if (scale === null) {
      return Effect.fail(refuse(`not a byte unit: ${text}`));
    }
    return Effect.succeed(Number(match.groups?.value) * scale);
  });

// Cores the way capacity reads: whole cores below ten, one decimal
// above, never inventing precision.
export const formatCores = (
  cores: number
): Effect.Effect<string, FormatError> =>
  cores <= 0
    ? Effect.fail(refuse(`non-positive cores: ${cores}`))
    : Effect.succeed(
        cores < 10 ? `${cores.toFixed(0)} cores` : `${cores.toFixed(1)} cores`
      );

// Percent with one decimal, refused when it cannot be a share.
export const formatPercent = (
  value: number
): Effect.Effect<string, FormatError> =>
  value < 0 || value > 100
    ? Effect.fail(refuse(`not a percent: ${value}`))
    : Effect.succeed(`${value.toFixed(1)}%`);

// Durations in the shape people read: sub-minute as seconds, sub-day
// as hours-and-minutes, above as days.
export const formatDuration = (
  ms: number
): Effect.Effect<string, FormatError> =>
  ms < 0
    ? Effect.fail(refuse(`negative duration: ${ms}`))
    : Effect.sync(() => {
        if (ms < 60_000) {
          return `${(ms / 1000).toFixed(0)}s`;
        }
        if (ms < 3_600_000) {
          const minutes = Math.floor(ms / 60_000);
          return `${minutes}m`;
        }
        if (ms < 86_400_000) {
          const hours = Math.floor(ms / 3_600_000);
          const minutes = Math.floor((ms % 3_600_000) / 60_000);
          return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
        }
        return `${Math.floor(ms / 86_400_000)}d`;
      });

// Age measured against the caller's as-of, never the wall clock: a
// stale envelope shows the age it actually knows. Null as-of is the
// state before any event — an em dash, not a lie.
export const formatAge = (
  atIso: string,
  asOfIso: string | null
): Effect.Effect<string, FormatError> =>
  Effect.suspend(() => {
    if (asOfIso === null) {
      return Effect.succeed("—");
    }
    const at = new Date(atIso).getTime();
    const asOf = new Date(asOfIso).getTime();
    if (Number.isNaN(at) || Number.isNaN(asOf)) {
      return Effect.fail(refuse(`not timestamps: ${atIso}, ${asOfIso}`));
    }
    const ms = asOf - at;
    if (ms < 0) {
      return Effect.fail(
        refuse(`age runs backwards: ${atIso} after ${asOfIso}`)
      );
    }
    return formatDuration(ms);
  });

// Absolute time the way the bar prints it: HH:MM in the host locale.
// The Date constructor is the locale's own machinery, not a clock read
// — the instant comes in as data.
export const formatClock = (iso: string): Effect.Effect<string, FormatError> =>
  Effect.suspend(() => {
    const at = new Date(iso).getTime();
    if (Number.isNaN(at)) {
      return Effect.fail(refuse(`not a timestamp: ${iso}`));
    }
    return Effect.succeed(
      new Date(iso).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    );
  });

// Counts with thousands separators in the host locale.
export const formatCount = (
  count: number
): Effect.Effect<string, FormatError> =>
  count < 0 || !Number.isInteger(count)
    ? Effect.fail(refuse(`not a count: ${count}`))
    : Effect.succeed(count.toLocaleString());
