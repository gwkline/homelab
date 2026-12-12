// SP-09's three contract tests, driven by fake sources: a dropped
// source reconnects and says so; a permanent failure surfaces instead of
// retrying forever; a slow subscriber never blocks the fold. The
// backoff policy is tuned to milliseconds so each test runs fast.
import { it } from "@effect/vitest";
import { Deferred, Effect, Option, Ref, Stream } from "effect";
import { assert } from "vitest";

import type {
  FeedEnvelope,
  FeedPolicy,
  FeedSource,
  FeedStatus,
} from "../server/src/feed/feed.ts";
import { defaultFeedPolicy, makeFeed } from "../server/src/feed/feed.ts";

interface Event {
  readonly name: string;
}

interface SourceError {
  readonly kind: "drop" | "refused";
}

const fold = (state: readonly string[], event: Event): readonly string[] => [
  ...state,
  event.name,
];

const fastPolicy: FeedPolicy = { baseMs: 1, capMs: 2, resetAfterMs: 60_000 };

// A read retried until it satisfies the predicate: the tests race the
// feed's async progress instead of sleeping a fixed schedule.
const waitFor = <S>(
  read: Effect.Effect<FeedEnvelope<S>>,
  satisfies: (envelope: FeedEnvelope<S>) => boolean
): Effect.Effect<FeedEnvelope<S>, string> =>
  Effect.flatMap(read, (envelope) =>
    satisfies(envelope)
      ? Effect.succeed(envelope)
      : Effect.andThen(Effect.sleep("5 millis"), () => waitFor(read, satisfies))
  );

// The first status that differs from `not`, typed as the feed's own
// vocabulary so every assertion names the contract it checks.
const nextStatus = (
  changes: Stream.Stream<FeedEnvelope<readonly string[]>>,
  not: FeedStatus
): Effect.Effect<FeedStatus, string> =>
  changes.pipe(
    Stream.filter((envelope) => envelope.status !== not),
    Stream.map((envelope) => envelope.status),
    Stream.runHead,
    Effect.flatMap((head) =>
      Option.match(head, {
        onNone: () => Effect.fail("no status change arrived"),
        onSome: (status) => Effect.succeed(status),
      })
    )
  );

it("the default backoff stays bounded", () => {
  // The growth doubles per failure, capped: the shape the reconnect
  // tests rely on, pinned here so a change to the defaults is a
  // deliberate one.
  assert.ok(defaultFeedPolicy.baseMs > 0);
  assert.ok(defaultFeedPolicy.baseMs <= defaultFeedPolicy.capMs);
  assert.ok(defaultFeedPolicy.resetAfterMs > 0);
});

it.live("a dropped source reconnects and says so", () =>
  Effect.gen(function* () {
    // Attempt 1 delivers two events then drops; attempt 2 delivers one.
    const attempts = yield* Ref.make(0);
    const feed = yield* makeFeed<Event, SourceError, readonly string[]>({
      fold,
      initial: [],
      source: {
        describe: (error) => `attempt failed (${error.kind})`,
        isPermanent: (error) => error.kind === "refused",
        open: (): Stream.Stream<Event, SourceError> =>
          Stream.unwrap(
            Effect.map(
              Ref.updateAndGet(attempts, (i) => i + 1),
              (n): Stream.Stream<Event, SourceError> =>
                n === 1
                  ? Stream.concat(
                      Stream.make(
                        { name: "first" } as const,
                        { name: "second" } as const
                      ),
                      Stream.fail<SourceError>({ kind: "drop" })
                    )
                  : Stream.concat(
                      // A clean close is a retry, so a source that
                      // ends replays — a real watch stays open, and
                      // this one must too, or "third" lands twice.
                      Stream.make({ name: "third" } as const),
                      Stream.never
                    )
            )
          ),
        policy: fastPolicy,
      },
    });
    const sawReconnecting = yield* nextStatus(feed.changes, "reconnecting");
    assert.equal(sawReconnecting, "live");
    const current = yield* waitFor(
      feed.current,
      (envelope) => envelope.state.length >= 3
    );
    assert.deepEqual([...current.state], ["first", "second", "third"]);
    assert.equal(current.status, "live");
  })
);

it.live("a permanent failure surfaces instead of retrying forever", () =>
  Effect.gen(function* () {
    const refused: FeedSource<Event, SourceError> = {
      describe: (error) => `refused (${error.kind})`,
      isPermanent: (error) => error.kind === "refused",
      open: () => Stream.fail<SourceError>({ kind: "refused" }),
      policy: fastPolicy,
    };
    const feed = yield* makeFeed<Event, SourceError, readonly string[]>({
      fold,
      initial: [],
      source: refused,
    });
    const denied = yield* Effect.timeout(
      nextStatus(feed.changes, "reconnecting"),
      "10 seconds"
    );
    assert.equal(denied, "permission-denied");
    // The denied state is the LAST envelope: the fold loop has ended,
    // and the page states it rather than rendering a dead feed as live.
    const current = yield* feed.current;
    assert.equal(current.status, "permission-denied");
  })
);

it.live("a slow subscriber never blocks the fold", () =>
  Effect.gen(function* () {
    // A burst far larger than the bus holds, with one subscriber that
    // reads a single element and then parks: if the fold waited for
    // it, the fold would stall and this test would never see the last
    // event.
    const total = 200;
    const feed = yield* makeFeed<Event, SourceError, readonly string[]>({
      fold,
      initial: [],
      source: {
        describe: (error) => `attempt failed (${error.kind})`,
        isPermanent: () => false,
        open: () =>
          // The burst then a live-but-silent source: a cleanly ended
          // stream would be retried and replay, doubling the fold.
          Stream.concat(
            Stream.fromIterable(
              Array.from({ length: total }, (_, i) => ({
                name: `event-${i}`,
              }))
            ),
            Stream.never
          ),
        policy: fastPolicy,
      },
    });
    const parked = yield* Deferred.make<null>();
    yield* Effect.forkScoped(
      Effect.andThen(Stream.runHead(feed.changes), () => Deferred.await(parked))
    );
    // The fold reaches the end of the burst regardless.
    const current = yield* waitFor(
      feed.current,
      (envelope) => envelope.state.length >= total
    );
    assert.equal(current.state.length, total);
    yield* Deferred.succeed(parked, null);
  })
);
