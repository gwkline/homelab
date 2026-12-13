import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import { loadProfiles, VictoriaMetricsFake } from "../src/fake.ts";
import { VictoriaMetrics } from "../src/victoriametrics.ts";

it.effect("cluster CPU and memory ranges sum the seeded machine series", () =>
  Effect.gen(function* () {
    const vm = yield* VictoriaMetrics;
    const queries = [
      'sum(rate(container_cpu_usage_seconds_total{id="/"}[5m]))',
      'sum(container_memory_working_set_bytes{id="/"})',
    ];
    for (const promql of queries) {
      const aggregate = yield* vm.querySeries({
        endSeconds: 1_797_000_900,
        promql,
        startSeconds: 1_797_000_000,
        stepSeconds: 300,
      });
      assert.equal(aggregate.length, 4);
      const firstPerMachine = yield* Effect.forEach(loadProfiles, (machine) =>
        vm.querySeries({
          endSeconds: 1_797_000_000,
          promql: promql.replace('{id="/"', `{id="/",node="${machine.name}"`),
          startSeconds: 1_797_000_000,
          stepSeconds: 300,
        })
      );
      assert.equal(
        aggregate[0]?.value,
        firstPerMachine.reduce(
          (sum, points) => sum + (points[0]?.value ?? 0),
          0
        )
      );
    }
  }).pipe(Effect.provide(VictoriaMetricsFake))
);
