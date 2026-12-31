import { Clock, DateTime, Effect } from "effect";

// The dev server's own clock, pinnable: the screenshot archive boots
// this server, and the fold's "as of" timestamps are real data — left
// unpinned, two slow runs straddle a minute and the archived bytes
// churn. CONSOLE_SHOTS_NOW pins those stamps to one instant; the
// production entry never sets it, and the pin is the archive's, not
// the app's.

export const nowIso = Effect.map(Clock.currentTimeMillis, (millis) =>
  DateTime.formatIso(DateTime.makeUnsafe(millis))
);

export const nowSeconds = Effect.map(Clock.currentTimeMillis, (millis) =>
  Math.floor(millis / 1000)
);

// Freeze wall time without spinning background polls or freezing timers.
export const pinnedClock = (
  iso: string,
  clock = Clock.Clock.defaultValue()
): Clock.Clock => {
  const millis = new Date(iso).getTime();
  const nanos = BigInt(millis) * 1_000_000n;
  return {
    currentTimeMillis: Effect.succeed(millis),
    currentTimeMillisUnsafe: () => millis,
    currentTimeNanos: Effect.succeed(nanos),
    currentTimeNanosUnsafe: () => nanos,
    monotonicTimeNanos: clock.monotonicTimeNanos,
    monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
    sleep: (duration) => clock.sleep(duration),
  };
};
