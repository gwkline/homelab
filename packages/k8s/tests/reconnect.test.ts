import { it } from "@effect/vitest";
import type { KubernetesError } from "@homelab/k8s/errors";
import { kubernetesError } from "@homelab/k8s/errors";
import { withReconnect, withReconnectTuned } from "@homelab/k8s/reconnect";
import type { ReconnectPolicy } from "@homelab/k8s/reconnect";
import { Clock, Effect, Exit, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

// Millisecond-scale policy: the semantics under test (growth, reset,
// fail-through) run in real time but stay fast enough to assert on.
const policy: ReconnectPolicy = {
  baseMs: 20,
  capMs: 160,
  resetAfterMs: 120,
};

// One scripted attempt: records the clock time it started, emits its ordinal,
// optionally stays healthy for a while, then drops.
const script = (ordinal: number, healthyMs: number) => {
  const started: number[] = [];
  const open = (): Stream.Stream<number, KubernetesError> =>
    Stream.unwrap(
      Effect.map(Clock.currentTimeMillis, (at) => {
        started.push(at);
        return Stream.concat(
          Stream.succeed(ordinal),
          Stream.concat(
            healthyMs === 0
              ? Stream.empty
              : Stream.drain(Stream.fromEffect(Effect.sleep(healthyMs))),
            Stream.fail(kubernetesError("watch", "fixture drop"))
          )
        );
      })
    );
  return { open, started };
};

it.live("the backoff grows and resets after a healthy connection", () =>
  Effect.gen(function* () {
    const first = script(1, 0);
    const second = script(2, 0);
    const third = script(3, policy.resetAfterMs + 20);
    const fourth = script(4, 0);
    const order = [first, second, third, fourth];
    let attempt = 0;

    const stream = withReconnectTuned(() => {
      const next = order[attempt];
      if (next === undefined) {
        return Stream.die(new Error("fixture exhausted"));
      }
      attempt += 1;
      return next.open();
    }, policy);

    const out = yield* Stream.runCollect(Stream.take(stream, 4));
    assert.deepStrictEqual([...out], [1, 2, 3, 4]);

    const [t1] = first.started;
    const [t2] = second.started;
    const [t3] = third.started;
    const [t4] = fourth.started;
    if (
      t1 === undefined ||
      t2 === undefined ||
      t3 === undefined ||
      t4 === undefined
    ) {
      assert.fail("an attempt never started");
    }

    const afterFirst = t2 - t1;
    const afterSecond = t3 - t2;
    // Attempt three lived out its healthy lifetime before dropping, so
    // the wait is what remains after subtracting that life.
    const healthyLife = policy.resetAfterMs + 20;
    const afterReset = t4 - t3 - healthyLife;

    // Lower bounds are strict: a backoff sleep cannot fire early. Upper
    // bounds absorb CI scheduler noise — the contract is the sequence
    // (base, doubled, reset) and the strict ordering below.
    assert.isTrue(afterFirst >= 16, `first delay ${afterFirst}`);
    assert.isTrue(afterFirst <= 80, `first delay ${afterFirst}`);
    assert.isTrue(afterSecond >= 32, `second delay ${afterSecond}`);
    assert.isTrue(afterSecond <= 160, `second delay ${afterSecond}`);
    assert.isTrue(afterReset >= 16, `reset delay ${afterReset}`);
    assert.isTrue(afterReset <= 80, `reset delay ${afterReset}`);
    assert.isTrue(
      afterReset < afterSecond,
      "reset did not beat the grown delay"
    );
  })
);

const forbidden = (): Stream.Stream<number, KubernetesError> =>
  Stream.fail(
    kubernetesError("list", "the API server answered /api/v1/nodes", 401)
  );

it.live("a permission failure fails through instead of retrying", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      Stream.runCollect(withReconnectTuned(forbidden, policy))
    );
    assert.isTrue(Exit.isFailure(exit));
  })
);

it.live(
  "a long attempt that published nothing does not reset the backoff",
  () =>
    Effect.gen(function* () {
      const slow = policy.resetAfterMs + 20;
      const started: number[] = [];
      const stream = withReconnectTuned(
        (): Stream.Stream<number, KubernetesError> => {
          if (started.length === 3) {
            return Stream.succeed(0);
          }
          return Stream.unwrap(
            Effect.map(Clock.currentTimeMillis, (at) => {
              started.push(at);
              return Stream.drain(Stream.fromEffect(Effect.sleep(slow))).pipe(
                Stream.concat(
                  Stream.fail(kubernetesError("watch", "fixture drop"))
                )
              );
            })
          );
        },
        policy
      );

      yield* Stream.runCollect(Stream.take(stream, 1));
      const [first = 0, second = 0, third = 0] = started;
      assert.isTrue(second - first - slow >= 16, "the first delay");
      assert.isTrue(third - second - slow >= 32, "the delay did not grow");
    })
);

// Each attempt takes `wait` to publish, then stays good for `held`.
const Attempts = Schema.Array(
  Schema.Struct({
    held: Schema.Literals([0, 1, 29, 30, 90]),
    publishes: Schema.Boolean,
    wait: Schema.Literals([0, 32, 600]),
  })
).check(Schema.isMinLength(1), Schema.isMaxLength(10));

const backoffs = (attempts: typeof Attempts.Type) =>
  Effect.gen(function* () {
    const ends: number[] = [];
    const gaps: number[] = [];
    let at = 0;
    const open = () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const ended = ends.at(-1);
          if (ended !== undefined) {
            gaps.push(now - ended);
          }
          const attempt = attempts[at];
          at += 1;
          if (attempt === undefined) {
            return Stream.never;
          }
          const { held, publishes, wait } = attempt;
          const fail = Stream.unwrap(
            Effect.map(Clock.currentTimeMillis, (end) => {
              ends.push(end);
              return Stream.fail(kubernetesError("watch", "fixture drop"));
            })
          );
          const after = (seconds: number) =>
            Stream.drain(Stream.fromEffect(Effect.sleep(`${seconds} seconds`)));
          return publishes
            ? after(wait).pipe(
                Stream.concat(Stream.succeed(1)),
                Stream.concat(after(held)),
                Stream.concat(fail)
              )
            : after(wait).pipe(Stream.concat(fail));
        })
      );
    yield* Effect.forkScoped(Stream.runDrain(withReconnect(open)));
    for (let second = 0; second < 8000; second += 1) {
      yield* TestClock.adjust("1 second");
    }
    return gaps;
  });

it.effect.prop(
  "backoff resets only after a publication stayed good, and stays capped",
  [Attempts],
  ([attempts]) =>
    Effect.gen(function* () {
      const gaps = yield* backoffs(attempts);
      assert.strictEqual(gaps.length, attempts.length);
      let failures = 0;
      for (const [at, { held, publishes }] of attempts.entries()) {
        failures = publishes && held >= 30 ? 0 : failures + 1;
        // 1 s, doubling to the cap; a reset waits the first step again.
        const base = [1, 1, 2, 4, 8, 16][failures] ?? 30;
        const gap = gaps[at] ?? 0;
        // The test clock moves in whole seconds.
        assert.isTrue(gap >= base * 800, `gap ${gap} after ${at}`);
        assert.isTrue(gap <= (base === 30 ? 31_000 : base * 1200 + 1000));
      }
    }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
  { arbitrary: { runs: 40 }, timeout: 120_000 }
);

it.effect("publishing late is not the same as staying good", () =>
  Effect.gen(function* () {
    const failed = { held: 0, publishes: false, wait: 0 } as const;
    const late = { held: 0, publishes: true, wait: 32 } as const;
    const gaps = yield* backoffs([failed, failed, late]);
    assert.isTrue((gaps[2] ?? 0) >= 3200, `third delay ${gaps[2]}`);
  })
);
