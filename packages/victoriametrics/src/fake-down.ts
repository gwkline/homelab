import { Effect, Layer } from "effect";

import { MetricsError } from "./errors.ts";
import { VictoriaMetrics } from "./victoriametrics.ts";

// The degraded boundary: metrics down, the rest of Console still works.
export const VictoriaMetricsDown = Layer.succeed(VictoriaMetrics)(
  VictoriaMetrics.of({
    queryInstant: () =>
      Effect.fail(
        new MetricsError({
          kind: "query",
          message: "fixture: victoria-metrics unreachable",
          status: 0,
        })
      ),
    queryInstantLabeled: () =>
      Effect.fail(
        new MetricsError({
          kind: "query",
          message: "fixture: victoria-metrics unreachable",
          status: 0,
        })
      ),
    querySeries: () =>
      Effect.fail(
        new MetricsError({
          kind: "query",
          message: "fixture: victoria-metrics unreachable",
          status: 0,
        })
      ),
    querySeriesLabeled: () =>
      Effect.fail(
        new MetricsError({
          kind: "query",
          message: "fixture: victoria-metrics unreachable",
          status: 0,
        })
      ),
  })
);
