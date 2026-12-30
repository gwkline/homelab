import { it } from "@effect/vitest";
import { DateTime, Duration, Effect, Queue, Stream } from "effect";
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
