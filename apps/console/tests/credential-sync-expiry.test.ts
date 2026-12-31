import { it } from "@effect/vitest";
import { Clock, DateTime, Duration, Effect, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import { expireStale } from "../web/src/credentials/credential-sync.ts";
import { credentialsReading } from "./overview-credentials.fixture.ts";

const frame = (lastUpdatedAt: string) => {
  const { data } = credentialsReading({ lastUpdatedAt });
  if (data === null) {
    assert.fail("the fixture reading has data");
  }
  return data;
};

it.effect("a quiet live frame stops being live at the freshness limit", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const frames = yield* Stream.toQueue(
      expireStale(Stream.concat(Stream.succeed(frame(now)), Stream.never)),
      { capacity: 4 }
    );
    assert.equal((yield* Queue.take(frames)).status, "live");
    yield* TestClock.adjust(Duration.minutes(90));
    assert.equal(yield* Queue.size(frames), 0);
    yield* TestClock.adjust(Duration.minutes(1));
    assert.equal((yield* Queue.take(frames)).status, "reconnecting");
  })
);

it.effect("a wall-clock jump is noticed, in either direction", () =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    let skew = 0;
    const jumping: Clock.Clock = {
      ...clock,
      currentTimeMillis: Effect.map(
        clock.currentTimeMillis,
        (now) => now + skew
      ),
      currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe() + skew,
      sleep: (duration) => clock.sleep(duration),
    };
    const minutes = (count: number) =>
      Duration.toMillis(Duration.minutes(count));
    const now = DateTime.formatIso(yield* DateTime.now);
    skew = minutes(89);
    const frames = yield* Stream.toQueue(
      expireStale(Stream.concat(Stream.succeed(frame(now)), Stream.never)).pipe(
        Stream.provideService(Clock.Clock, jumping)
      ),
      { capacity: 4 }
    );
    const status = Effect.map(Queue.take(frames), (data) => data.status);
    assert.equal(yield* status, "live");
    skew += minutes(2);
    yield* TestClock.adjust(Duration.seconds(5));
    assert.equal(yield* Queue.size(frames), 1);
    assert.equal(yield* status, "reconnecting");
    skew -= minutes(60);
    yield* TestClock.adjust(Duration.seconds(5));
    assert.equal(yield* Queue.size(frames), 1);
    assert.equal(yield* status, "live");
    // Thirty-one minutes old: the delay measured before the jump has no say.
    yield* TestClock.adjust(Duration.minutes(2));
    assert.equal(yield* Queue.size(frames), 0);
  })
);
