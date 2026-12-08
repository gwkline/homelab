import { Clock, Duration, Effect, Random, Stream } from "effect";

import type { KubernetesError } from "./errors.ts";
import { isPermanent } from "./errors.ts";

// A dropped connection retries forever, backing off from the base to the
// cap with jitter; a connection that stayed healthy for resetAfter resets
// the backoff to the base, so a long-lived watch that eventually drops
// reconnects fast instead of waiting out a grown delay. Permission
// failures fail through: retrying a 401 hides it from the page.
export interface ReconnectPolicy {
  readonly baseMs: number;
  readonly capMs: number;
  readonly resetAfterMs: number;
}

export const defaultPolicy: ReconnectPolicy = {
  baseMs: 1000,
  capMs: 30_000,
  resetAfterMs: 30_000,
};

const JITTER_MIN = 0.8;
const JITTER_MAX = 1.2;

// failures counts the drops so far: the first retry waits the base, each
// further drop doubles up to the cap, and a reset counts as fresh.
export const delayFor = (
  policy: ReconnectPolicy,
  failures: number
): Effect.Effect<number> =>
  Effect.map(Random.nextBetween(JITTER_MIN, JITTER_MAX), (jitter) => {
    const growth = failures === 0 ? 0 : failures - 1;
    const raw = Math.min(policy.baseMs * 2 ** growth, policy.capMs);
    return raw * jitter;
  });

// A connection that stayed healthy for resetAfter resets the growth: the
// measurement covers both dropped and cleanly-closed attempts, because
// the watch stream ends rather than fails when the server hangs up.
const nextFailures = (
  startedAt: number,
  failures: number,
  policy: ReconnectPolicy
): Effect.Effect<number> =>
  Effect.map(Clock.currentTimeMillis, (now) =>
    now - startedAt >= policy.resetAfterMs ? 0 : failures + 1
  );

const sleepBackoff = (
  policy: ReconnectPolicy,
  next: number
): Effect.Effect<void> =>
  Effect.flatMap(delayFor(policy, next), (ms) =>
    Effect.sleep(Duration.millis(ms))
  );

// `open` starts one attempt: a stream that ends in failure when the
// connection drops. The returned stream never ends on transient failures;
// each attempt begins after the measured backoff, and every wait is logged
// so a slow reconnect is visible in the panel's own logs.
export const withReconnectTuned = <A, R>(
  open: () => Stream.Stream<A, KubernetesError, R>,
  policy: ReconnectPolicy
): Stream.Stream<A, KubernetesError, R> => {
  const backoff = (
    startedAt: number,
    failures: number,
    reason: string
  ): Stream.Stream<A, KubernetesError, R> =>
    Stream.flatMap(
      Stream.fromEffect(
        Effect.flatMap(nextFailures(startedAt, failures, policy), (next) =>
          Effect.as(
            Effect.tap(sleepBackoff(policy, next), () =>
              Effect.logWarning(`kubernetes watch retrying after ${reason}`)
            ),
            next
          )
        )
      ),
      (next) => loop(next)
    );

  // Mutual recursion with backoff: one cycle, two halves.
  const loop = (failures: number): Stream.Stream<A, KubernetesError, R> =>
    Stream.unwrap(
      Effect.map(Clock.currentTimeMillis, (startedAt) =>
        Stream.concat(
          Stream.catchTag(
            open(),
            "KubernetesError",
            (error: KubernetesError) =>
              isPermanent(error)
                ? Stream.fail(error)
                : backoff(startedAt, failures, error.message)
          ),
          backoff(startedAt, failures, "the watch stream closed")
        )
      )
    );

  return loop(0);
};

export const withReconnect = <A, R>(
  open: () => Stream.Stream<A, KubernetesError, R>,
  policy: ReconnectPolicy = defaultPolicy
): Stream.Stream<A, KubernetesError, R> => withReconnectTuned(open, policy);
