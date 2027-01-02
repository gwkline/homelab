import { Clock, Duration, Effect, Random, Stream } from "effect";

import type { KubernetesError } from "./errors.ts";
import { isPermanent } from "./errors.ts";

// A dropped connection retries forever, backing off from the base to the
// cap with jitter; a connection that published and lasted resetAfter resets
// the backoff to the base, so a long-lived watch that eventually drops
// reconnects fast instead of waiting out a grown delay. A refused list or
// credential fails through. A refused watch is reported as permanent but
// retried, so restoring the grant recovers without a restart.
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

// What happened to the last attempt, reported through `onStatus` so the
// fold can say whether its data is live, ageing through a reconnect, or
// gone because the API refused us. `live` fires when a connection starts
// producing again.
export type ReconnectStatus =
  | { readonly _tag: "live" }
  | { readonly _tag: "reconnecting"; readonly reason: string }
  | { readonly _tag: "permanent"; readonly reason: string };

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
    return Math.min(raw * jitter, policy.capMs);
  });

interface Attempt {
  publishedAt: number | undefined;
}

// A publication that then stayed good for resetAfter resets the growth; one
// that only took a long time to arrive or fail has not been healthy. The
// measurement covers both dropped and cleanly-closed attempts, because the
// watch stream ends rather than fails when the server hangs up.
const nextFailures = (
  attempt: Attempt,
  failures: number,
  policy: ReconnectPolicy
): Effect.Effect<number> =>
  Effect.map(Clock.currentTimeMillis, (now) =>
    attempt.publishedAt !== undefined &&
    now - attempt.publishedAt >= policy.resetAfterMs
      ? 0
      : failures + 1
  );

const sleepBackoff = (
  policy: ReconnectPolicy,
  next: number
): Effect.Effect<void> =>
  Effect.flatMap(delayFor(policy, next), (ms) =>
    // Whole milliseconds, so elapsed times add up exactly.
    Effect.sleep(Duration.millis(Math.round(ms)))
  );

export interface ReconnectHooks {
  // Fires once per state transition: reconnecting when an attempt fails
  // or closes, live when the next attempt produces, permanent when the
  // stream gives up. The observer sees failures, not data.
  readonly onStatus?:
    | ((status: ReconnectStatus) => Effect.Effect<void>)
    | undefined;
}

// `open` starts one attempt: a stream that ends in failure when the
// connection drops. The returned stream never ends on transient failures;
// each attempt begins after the measured backoff, and every wait is logged
// so a slow reconnect is visible in Console's own logs.
export const withReconnectTuned = <A, R>(
  open: () => Stream.Stream<A, KubernetesError, R>,
  policy: ReconnectPolicy,
  hooks: ReconnectHooks = {},
  confirms: (element: A) => boolean = () => true
): Stream.Stream<A, KubernetesError, R> => {
  const report = (status: ReconnectStatus): Effect.Effect<void> =>
    hooks.onStatus === undefined ? Effect.void : hooks.onStatus(status);

  // A live connection is one whose attempt produced something confirmed, so a
  // flapping connect/disconnect never claims data is fresh.
  const attemptLive = (attempt: Attempt) =>
    Stream.tap(open(), (element) =>
      confirms(element)
        ? Effect.flatMap(Clock.currentTimeMillis, (now) => {
            attempt.publishedAt ??= now;
            return report({ _tag: "live" });
          })
        : Effect.void
    );

  const backoff = (
    attempt: Attempt,
    failures: number,
    reason: string,
    refused = false
  ): Stream.Stream<A, KubernetesError, R> =>
    Stream.flatMap(
      Stream.fromEffect(
        Effect.flatMap(nextFailures(attempt, failures, policy), (next) =>
          Effect.as(
            Effect.tap(sleepBackoff(policy, next), () =>
              Effect.logWarning(`kubernetes watch retrying after ${reason}`)
            ),
            next
          )
        )
      ),
      (next) => loop(next, refused)
    );

  const refusedWatch = (
    attempt: Attempt,
    failures: number,
    error: KubernetesError,
    wasRefused: boolean
  ): Stream.Stream<A, KubernetesError, R> =>
    Stream.unwrap(
      Effect.as(
        wasRefused
          ? Effect.void
          : report({ _tag: "permanent", reason: error.message }),
        backoff(attempt, failures, error.message, true)
      )
    );

  // Mutual recursion with backoff: one cycle, two halves.
  const loop = (
    failures: number,
    wasRefused: boolean
  ): Stream.Stream<A, KubernetesError, R> =>
    Stream.unwrap(
      Effect.sync(() => {
        // Data since the last refusal makes the next one news again.
        const attempt: Attempt = { publishedAt: undefined };
        return Stream.concat(
          Stream.catchTag(
            attemptLive(attempt),
            "KubernetesError",
            (error: KubernetesError) => {
              if (error.kind === "watch" && error.status === 403) {
                return refusedWatch(
                  attempt,
                  failures,
                  error,
                  wasRefused && attempt.publishedAt === undefined
                );
              }
              return isPermanent(error)
                ? Stream.unwrap(
                    Effect.as(
                      report({ _tag: "permanent", reason: error.message }),
                      Stream.fail(error)
                    )
                  )
                : Stream.unwrap(
                    Effect.as(
                      report({ _tag: "reconnecting", reason: error.message }),
                      backoff(attempt, failures, error.message)
                    )
                  );
            }
          ),
          // A clean server close is a drop, not a success: the watch
          // never ends on purpose.
          Stream.unwrap(
            Effect.as(
              report({
                _tag: "reconnecting",
                reason: "the watch stream closed",
              }),
              backoff(attempt, failures, "the watch stream closed")
            )
          )
        );
      })
    );

  return loop(0, false);
};

export const withReconnect = <A, R>(
  open: () => Stream.Stream<A, KubernetesError, R>,
  policy: ReconnectPolicy = defaultPolicy,
  hooks: ReconnectHooks = {},
  confirms?: (element: A) => boolean
): Stream.Stream<A, KubernetesError, R> =>
  withReconnectTuned(open, policy, hooks, confirms);
