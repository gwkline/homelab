import type { MetricSeries } from "@homelab/domain/metrics";
import { Effect, Layer } from "effect";

import { MetricsError } from "../errors.ts";
import { VictoriaMetricsClient } from "./victoriametrics.ts";

// What a test wants the boundary to answer: the series a range query
// returns and the values each label takes. The fake serves exactly
// this, so a test states its data instead of re-deriving it.
export interface FakeMetrics {
  readonly labelValues: Readonly<Record<string, readonly string[]>>;
  readonly series: readonly MetricSeries[];
}

// The test layer: the same shapes the live layer answers, from memory.
// An unknown label has no values — the real API returns an empty list,
// not an error — so the fake does too.
export const VictoriaMetricsClientFake = (
  metrics: FakeMetrics
): Layer.Layer<VictoriaMetricsClient> =>
  Layer.succeed(VictoriaMetricsClient)(
    VictoriaMetricsClient.of({
      labelValues: ({ label }) =>
        Effect.succeed(metrics.labelValues[label] ?? []),
      queryRange: () => Effect.succeed(metrics.series),
    })
  );

// The degraded layer: metrics down, the rest of the panel still works.
export const VictoriaMetricsClientDown: Layer.Layer<VictoriaMetricsClient> =
  Layer.succeed(VictoriaMetricsClient)(
    VictoriaMetricsClient.of({
      labelValues: () =>
        Effect.fail(
          new MetricsError({
            kind: "query",
            message: "fixture: victoria-metrics unreachable",
            status: 0,
          })
        ),
      queryRange: () =>
        Effect.fail(
          new MetricsError({
            kind: "query",
            message: "fixture: victoria-metrics unreachable",
            status: 0,
          })
        ),
    })
  );
