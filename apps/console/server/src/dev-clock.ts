import { Effect } from "effect";
import type { Clock } from "effect";

// The dev server's own clock, pinnable: the screenshot archive boots
// this server, and the fold's "as of" timestamps are real data — left
// unpinned, two slow runs straddle a minute and the archived bytes
// churn. CONSOLE_SHOTS_NOW pins those stamps to one instant; the
// production entry never sets it, and the pin is the archive's, not
// the app's.

const pinned = (): string | undefined =>
  // The dev server's own wiring: an entry point's env is its contract.
  // slop: the dev entry's own environment, not app configuration
  process.env.CONSOLE_SHOTS_NOW;

// The fold's event stamps: pinned when the archive asks, real
// otherwise.
export const nowIso = (): string => pinned() ?? new Date().toISOString();

// The polls' window bounds, in epoch seconds, pinned the same way.
export const nowSeconds = (): number => {
  const fixed = pinned();
  if (fixed !== undefined) {
    return Math.floor(new Date(fixed).getTime() / 1000);
  }
  // slop: a server poll's window bounds, not a render's clock
  return Math.floor(Date.now() / 1000);
};

// The Effect Clock, pinned for the archive's boots: the rpc's history
// window reads the service, so the chart data and its axis labels are
// the same bytes on every regeneration. Sleep never resolves under
// the pin — harmless for an archive run, whose first passes are
// immediate.

export const pinnedClock = (iso: string): Clock.Clock => {
  const millis = new Date(iso).getTime();
  return {
    currentTimeMillis: Effect.succeed(millis),
    currentTimeMillisUnsafe: () => millis,
    currentTimeNanos: Effect.succeed(BigInt(millis) * 1_000_000n),
    currentTimeNanosUnsafe: () => BigInt(millis) * 1_000_000n,
    monotonicTimeNanos: Effect.succeed(0n),
    monotonicTimeNanosUnsafe: () => 0n,
    sleep: () => Effect.void,
  };
};
