import type { SeriesPoint } from "@homelab/domain/series";
import { Effect, Layer } from "effect";

import { MetricsError } from "./errors.ts";
import { VictoriaMetrics } from "./victoriametrics.ts";

const wave = (
  start: number,
  end: number,
  step: number
): readonly SeriesPoint[] => {
  const points: SeriesPoint[] = [];
  for (let at = start; at <= end; at += step) {
    points.push({ at: at * 1000, value: 50 + 20 * Math.sin(at / 600) });
  }
  return points;
};

// Deterministic metrics for tests and Plays: a wave for the charts and a
// fixed scalar for the readouts, so assertions never depend on a clock.
export const VictoriaMetricsFake = Layer.succeed(VictoriaMetrics)(
  VictoriaMetrics.of({
    queryInstant: () => Effect.succeed(42),
    // The same grouped shape the real boundary returns for by (node)
    // queries, so the fold's label-based merge runs identically in
    // tests and against the cluster.
    queryInstantLabeled: () =>
      Effect.succeed([
        { labels: { node: "server" }, value: 42 },
        { labels: { node: "agent-1" }, value: 42 },
      ]),
    querySeries: ({ startSeconds, endSeconds, stepSeconds }) =>
      Effect.succeed(wave(startSeconds, endSeconds, stepSeconds)),
  })
);

// The degraded boundary: metrics down, the rest of the panel still works.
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
  })
);
