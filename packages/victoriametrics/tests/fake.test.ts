import { it } from "@effect/vitest";
import {
  VictoriaMetricsFake,
  VictoriaMetricsDown,
} from "@homelab/victoriametrics/fake";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Exit, Effect } from "effect";
import { assert } from "vitest";

it.effect("the fake instant query answers a scalar", () =>
  Effect.gen(function* () {
    const vm = yield* VictoriaMetrics;
    const value = yield* vm.queryInstant({ promql: "up" });
    assert.deepStrictEqual(value, 42);
  }).pipe(Effect.provide(VictoriaMetricsFake))
);

it.effect("the fake range query answers a wave covering the window", () =>
  Effect.gen(function* () {
    const vm = yield* VictoriaMetrics;
    const points = yield* vm.querySeries({
      endSeconds: 600,
      promql: "up",
      startSeconds: 0,
      stepSeconds: 60,
    });
    assert.deepStrictEqual(points.length, 11);
    assert.deepStrictEqual(points[0]?.at, 0);
    assert.deepStrictEqual(points.at(-1)?.at, 600_000);
  }).pipe(Effect.provide(VictoriaMetricsFake))
);

it.effect("the degraded boundary fails typed, not fatally", () =>
  Effect.gen(function* () {
    const vm = yield* VictoriaMetrics;
    const exit = yield* Effect.exit(vm.queryInstant({ promql: "up" }));
    assert.isTrue(Exit.isFailure(exit));
  }).pipe(Effect.provide(VictoriaMetricsDown))
);
