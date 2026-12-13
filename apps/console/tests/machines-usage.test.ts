import { it } from "@effect/vitest";
import type { Machine } from "@homelab/domain/machine";
import { Effect, Ref } from "effect";
import { assert } from "vitest";

import {
  collectTrendOnce,
  mergeTrendSamples,
} from "../server/src/machines-usage.ts";

it("keeps a bounded ordered trend and replaces overlapping timestamps", () => {
  const now = 10 * 60 * 60 * 1000;
  assert.deepEqual(
    mergeTrendSamples(
      [
        { at: now - 6 * 60 * 60 * 1000 - 1, value: 5 },
        { at: now - 60_000, value: 10 },
      ],
      [
        { at: now - 60_000, value: 11 },
        { at: now, value: 12 },
        { at: now + 30_000, value: 13 },
      ],
      now
    ),
    [
      { at: now - 60_000, value: 11 },
      { at: now, value: 12 },
    ]
  );
});

it.effect(
  "reads the full history once, then only the overlapping refresh window",
  () =>
    Effect.gen(function* () {
      const windows: Array<{
        readonly hours: number;
        readonly stepSeconds: number;
      }> = [];
      const refs = {
        initializedRef: yield* Ref.make(false),
        machinesRef: yield* Ref.make<ReadonlyMap<string, Machine>>(new Map()),
        trendRef: yield* Ref.make({
          cpu: [] as readonly { readonly at: number; readonly value: number }[],
          cpuStale: false,
          memory: [] as readonly {
            readonly at: number;
            readonly value: number;
          }[],
          memoryStale: false,
        }),
      };
      const query = (_promql: string, window: (typeof windows)[number]) => {
        windows.push(window);
        return Effect.succeed([]);
      };

      yield* collectTrendOnce(query, refs);
      yield* collectTrendOnce(query, refs);

      assert.deepEqual(windows, [
        { hours: 6, stepSeconds: 30 },
        { hours: 6, stepSeconds: 30 },
        { hours: 0.1, stepSeconds: 30 },
        { hours: 0.1, stepSeconds: 30 },
      ]);
    })
);
