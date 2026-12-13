import { it } from "@effect/vitest";
import type { TrendSample } from "@homelab/api/machines";
import type { Machine } from "@homelab/domain/machine";
import { metricsError } from "@homelab/victoriametrics/errors";
import { Effect, Ref } from "effect";
import { assert, describe, expect } from "vitest";

import { collectTrendOnce } from "../server/src/machines-trends.ts";
import { historyState } from "../web/src/overview/overview-history.ts";

describe("Overview history presentation", () => {
  it("orders samples by timestamp and preserves flat and single-point values", () => {
    const ordered = historyState(
      [
        { at: 3, value: 0 },
        { at: 1, value: 0 },
        { at: 2, value: 0 },
      ],
      false
    );
    expect(ordered.readings).toEqual([0, 0, 0]);
    expect(ordered.gaps).toBe(0);
    expect(ordered.state._tag).toBe("ok");
    expect(historyState([{ at: 1, value: 17 }], false).readings).toEqual([17]);
    expect(historyState([], false).state._tag).toBe("no-data");
    expect(
      historyState(
        [
          { at: 0, value: 1 },
          { at: 300_000, value: 2 },
          { at: 900_000, value: 3 },
        ],
        false
      ).gaps
    ).toBe(1);
  });
});

it.effect("one failed trend series preserves only its own last samples", () =>
  Effect.gen(function* () {
    const old: readonly TrendSample[] = [{ at: 1, value: 22 }];
    const trendRef = yield* Ref.make<{
      readonly cpu: readonly TrendSample[];
      readonly cpuStale: boolean;
      readonly memory: readonly TrendSample[];
      readonly memoryStale: boolean;
    }>({
      cpu: old,
      cpuStale: false,
      memory: [],
      memoryStale: false,
    });
    const initializedRef = yield* Ref.make(false);
    const machinesRef = yield* Ref.make<ReadonlyMap<string, Machine>>(
      new Map()
    );
    yield* collectTrendOnce(
      (promql) =>
        promql.startsWith("sum(rate")
          ? Effect.fail(metricsError("query", "CPU fixture failure"))
          : Effect.succeed([{ at: 2, value: 0 }]),
      { initializedRef, machinesRef, trendRef }
    );
    const trend = yield* Ref.get(trendRef);
    assert.deepEqual(trend.cpu, old);
    assert.equal(trend.cpuStale, true);
    assert.deepEqual(trend.memory, []);
    assert.equal(trend.memoryStale, false);
  })
);
