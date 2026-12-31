import { it } from "@effect/vitest";
import { kubernetesError } from "@homelab/k8s/errors";
import { defaultPolicy, delayFor, withReconnect } from "@homelab/k8s/reconnect";
import { Effect, Stream } from "effect";
import { assert } from "vitest";

const refused = Stream.fail(kubernetesError("watch", "refused", 403));

it.live("a refusal after published data is reported again", () =>
  Effect.gen(function* () {
    // Refused, then data, refused in-stream, and refused at the open.
    const attempts = [
      refused,
      Stream.concat(Stream.succeed(1), refused),
      refused,
      Stream.succeed(2),
    ];
    let next = 0;
    const seen: string[] = [];
    yield* withReconnect(
      () => Stream.suspend(() => attempts[(next += 1) - 1] ?? Stream.never),
      { baseMs: 1, capMs: 1, resetAfterMs: 60_000 },
      {
        onStatus: ({ _tag }) =>
          Effect.sync(() => {
            seen.push(_tag);
          }),
      }
    ).pipe(Stream.take(2), Stream.runDrain);
    assert.deepEqual(seen, ["permanent", "live", "permanent", "live"]);
  })
);

it.effect("a saturated backoff never exceeds its cap", () =>
  Effect.gen(function* () {
    const delays = yield* Effect.all(
      Array.from({ length: 200 }, () => delayFor(defaultPolicy, 20))
    );
    assert.isAtMost(Math.max(...delays), defaultPolicy.capMs);
    assert.isAtLeast(Math.min(...delays), defaultPolicy.capMs * 0.8);
  })
);
