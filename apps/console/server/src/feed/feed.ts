// The generic server feed: watch -> fold -> broadcast. One source is
// opened once, folded into whole-collection state, and every subscriber
// receives that state with the facts a page must state — whether the
// source is live, how old the last event is, and when the current
// status began. Slow subscribers drop elements rather than blocking
// the fold, because every element is whole state: a slow consumer
// loses nothing the next element does not restore.
//
// SP-09's contract, each with a test: a dropped source reconnects and
// says so; a permanent failure surfaces instead of retrying forever;
// a slow subscriber never blocks the others.
import { Clock, Effect, PubSub, Random, Ref, Stream } from "effect";
import type { Scope } from "effect";

// Why the feed last changed — the vocabulary the Live envelope carries,
// defined once so every feed reports it identically.
export type FeedStatus = "live" | "reconnecting" | "permission-denied";

export interface FeedEnvelope<S> {
  readonly lastUpdatedAt: string | null;
  readonly since: string | null;
  readonly state: S;
  readonly status: FeedStatus;
}

// The backoff story: the first retry waits the base, each further drop
// doubles up to the cap, and a healthy stretch resets the growth so a
// long-lived connection that eventually drops reconnects fast.
export interface FeedPolicy {
  readonly baseMs: number;
  readonly capMs: number;
  readonly resetAfterMs: number;
}

export const defaultFeedPolicy: FeedPolicy = {
  baseMs: 1,
  capMs: 4,
  resetAfterMs: 60_000,
};

// One source attempt answers a stream that ends in failure when the
// connection drops and ends cleanly when the server hangs up; the feed
// retries both. `isPermanent` decides which failures surface instead of
// hiding behind a forever backoff; `describe` names them for the
// status without carrying the raw error anywhere.
export interface FeedSource<A, E> {
  readonly describe: (error: E) => string;
  readonly isPermanent: (error: E) => boolean;
  readonly open: () => Stream.Stream<A, E>;
  readonly policy?: FeedPolicy | undefined;
}

export interface Feed<S> {
  // The whole-state stream a subscriber renders. The first element is
  // the current snapshot, so a late joiner never waits for an event.
  readonly changes: Stream.Stream<FeedEnvelope<S>>;
  // The current state without subscribing — readiness checks read this.
  readonly current: Effect.Effect<FeedEnvelope<S>>;
}

export interface FeedConfig<A, E, S> {
  // How the collection grows. Pure, so a test can drive any sequence.
  readonly fold: (state: S, event: A) => S;
  readonly initial: S;
  readonly source: FeedSource<A, E>;
}

interface StatusStamp {
  readonly since: string | null;
  readonly status: FeedStatus;
}

const stamped = (status: FeedStatus): StatusStamp => ({
  since: new Date().toISOString(),
  status,
});

type AttemptEnd = "dropped" | "closed" | "permanent";

// The feed, built inside a scope because it owns one long-lived fiber.
// Subscribers share a dropping PubSub: whole state means a dropped
// element costs a slow client nothing, and the fold never waits.
export const makeFeed = <A, E, S>(
  config: FeedConfig<A, E, S>
): Effect.Effect<Feed<S>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const policy = config.source.policy ?? defaultFeedPolicy;

    const stateRef = yield* Ref.make<S>(config.initial);
    const statusRef = yield* Ref.make<StatusStamp>({
      since: null,
      status: "reconnecting",
    });
    const lastUpdateRef = yield* Ref.make<string | null>(null);
    const bus = yield* PubSub.dropping<FeedEnvelope<S>>(64);

    const read = Effect.map(
      Effect.all([
        Ref.get(stateRef),
        Ref.get(statusRef),
        Ref.get(lastUpdateRef),
      ]),
      ([state, { since, status }, lastUpdatedAt]) => ({
        lastUpdatedAt,
        since,
        state,
        status,
      })
    );

    const loop = Effect.gen(function* () {
      let failures = 0;
      while (true) {
        const startedAt = yield* Clock.currentTimeMillis;
        // One attempt end to end: fold and publish per event, stamp
        // live on the first, then answer how the attempt ended so the
        // loop can decide what to retry.
        let produced = false;
        const end: AttemptEnd = yield* config.source.open().pipe(
          Stream.mapEffect((event) =>
            Effect.gen(function* () {
              if (!produced) {
                produced = true;
                yield* Ref.update(statusRef, () => stamped("live"));
              }
              const state = yield* Ref.updateAndGet(stateRef, (current) =>
                config.fold(current, event)
              );
              const lastUpdatedAt = new Date().toISOString();
              yield* Ref.set(lastUpdateRef, lastUpdatedAt);
              const { since, status } = yield* Ref.get(statusRef);
              yield* PubSub.publish(bus, {
                lastUpdatedAt,
                since,
                state,
                status,
              });
            })
          ),
          Stream.runDrain,
          Effect.as<AttemptEnd>("closed"),
          Effect.catch((error: E) =>
            Effect.succeed<AttemptEnd>(
              config.source.isPermanent(error) ? "permanent" : "dropped"
            )
          )
        );
        if (end === "permanent") {
          yield* Ref.update(statusRef, () => stamped("permission-denied"));
          yield* PubSub.publish(bus, yield* read);
          return;
        }
        // A dropped or cleanly-closed attempt both mean "retry": a
        // hangup is indistinguishable from a break on the fold's
        // side, and both say the data is ageing.
        yield* Ref.update(statusRef, () => stamped("reconnecting"));
        yield* PubSub.publish(bus, yield* read);
        const healthy =
          (yield* Clock.currentTimeMillis) - startedAt >= policy.resetAfterMs;
        failures = healthy ? 0 : failures + 1;
        const growth = failures === 0 ? 0 : failures - 1;
        const raw = Math.min(policy.baseMs * 2 ** growth, policy.capMs);
        const jitter = yield* Random.nextBetween(0.8, 1.2);
        // slop: a wait floor, not a reading clamped into plausibility
        yield* Effect.sleep(Math.max(1, raw * jitter));
      }
    });
    yield* Effect.forkScoped(loop);

    return {
      changes: Stream.unwrap(
        Effect.map(PubSub.subscribe(bus), (subscription) =>
          Stream.concat(
            Stream.unwrap(Effect.map(read, Stream.succeed)),
            Stream.fromSubscription(subscription)
          )
        )
      ),
      current: read,
    };
  });
