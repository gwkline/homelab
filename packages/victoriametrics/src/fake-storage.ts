import type { MetricSeries } from "@homelab/domain/metrics";
import type { SeriesPoint } from "@homelab/domain/series";
import type { Effect as EffectType } from "effect";
import { Effect, Layer } from "effect";

import { MetricsError } from "./errors.ts";
import { nowSeconds } from "./fake-clock.ts";
import { VictoriaMetrics } from "./victoriametrics.ts";
import type {
  InstantQuery,
  InstantSample,
  RangeQuery,
} from "./victoriametrics.ts";

const gib = 1_073_741_824;
const mib = 1_048_576;

const fixtureRows = [
  {
    capacity: 128 * gib,
    claim: "console-data",
    growth: 3 * gib,
    namespace: "agents",
    node: "server",
    used: 68 * gib,
  },
  {
    capacity: 32 * gib,
    claim: "cache-data",
    growth: 128 * mib,
    namespace: "agents",
    node: "agent-1",
    used: 8 * gib,
  },
  {
    capacity: 64 * gib,
    claim: "pg-primary",
    growth: 512 * mib,
    namespace: "database",
    node: "server",
    used: 18 * gib,
  },
] as const;

const labelsOf = (row: (typeof fixtureRows)[number]) => ({
  namespace: row.namespace,
  node: row.node,
  persistentvolumeclaim: row.claim,
});

export const storageInstant = (
  promql: string
): readonly InstantSample[] | null => {
  if (!promql.includes("persistentvolumeclaim")) {
    return null;
  }
  if (promql.includes("timestamp(kubelet_volume_stats_used_bytes)")) {
    return fixtureRows.map((row) => ({
      labels: labelsOf(row),
      value: nowSeconds() - 30,
    }));
  }
  if (promql.includes("delta(kubelet_volume_stats_used_bytes[")) {
    return fixtureRows.map((row) => ({
      labels: labelsOf(row),
      value: row.growth,
    }));
  }
  const offset = promql.includes("offset 24h");
  return fixtureRows.map((row) => {
    let value = row.used - (offset ? row.growth : 0);
    if (promql.includes("capacity_bytes")) {
      value = row.capacity;
    } else if (promql.includes("available_bytes")) {
      value = row.capacity - row.used;
    }
    return { labels: labelsOf(row), value };
  });
};

export const storageSeries = (
  promql: string,
  startSeconds: number,
  endSeconds: number,
  stepSeconds: number
): readonly SeriesPoint[] | null => {
  if (!promql.includes("kubelet_volume_stats_used_bytes")) {
    return null;
  }
  const claim = /persistentvolumeclaim="(?<claim>[a-z0-9.-]+)"/u.exec(promql)
    ?.groups?.claim;
  const namespace = /namespace="(?<namespace>[a-z0-9.-]+)"/u.exec(promql)
    ?.groups?.namespace;
  const row = fixtureRows.find(
    (entry) => entry.claim === claim && entry.namespace === namespace
  );
  if (row === undefined) {
    return [];
  }
  const points: SeriesPoint[] = [];
  for (let at = startSeconds; at <= endSeconds; at += stepSeconds) {
    points.push({
      at: at * 1000,
      value:
        row.used +
        ((at - startSeconds) /
          Math.max(stepSeconds, endSeconds - startSeconds)) *
          row.growth,
    });
  }
  return points;
};

export const storageSeriesLabeled = (
  promql: string,
  startSeconds: number,
  endSeconds: number,
  stepSeconds: number
): readonly MetricSeries[] | null => {
  if (!promql.includes("kubelet_volume_stats_used_bytes")) {
    return null;
  }
  return fixtureRows.map((row) => ({
    labels: labelsOf(row),
    samples: Array.from(
      { length: Math.floor((endSeconds - startSeconds) / stepSeconds) + 1 },
      (_, index) => {
        const at = startSeconds + index * stepSeconds;
        return {
          at: at * 1000,
          value:
            row.used +
            ((at - startSeconds) /
              Math.max(stepSeconds, endSeconds - startSeconds)) *
              row.growth,
        };
      }
    ),
  }));
};

interface FakeMetrics {
  readonly queryInstant: (
    query: InstantQuery
  ) => EffectType.Effect<number | null, MetricsError>;
  readonly queryInstantLabeled: (
    query: InstantQuery
  ) => EffectType.Effect<readonly InstantSample[], MetricsError>;
  readonly querySeries: (
    query: RangeQuery
  ) => EffectType.Effect<readonly SeriesPoint[], MetricsError>;
  readonly querySeriesLabeled: (
    query: RangeQuery
  ) => EffectType.Effect<readonly MetricSeries[], MetricsError>;
}

export const storageStateLayer =
  (fakeMetrics: FakeMetrics) =>
  (
    state: "denied" | "empty" | "failed" | "partial"
  ): Layer.Layer<VictoriaMetrics> =>
    Layer.succeed(VictoriaMetrics)(
      VictoriaMetrics.of({
        ...fakeMetrics,
        queryInstantLabeled: ({ promql }) => {
          if (!promql.includes("persistentvolumeclaim")) {
            return fakeMetrics.queryInstantLabeled({ promql });
          }
          if (state === "empty") {
            return Effect.succeed([]);
          }
          if (state === "denied") {
            return Effect.fail(
              new MetricsError({
                kind: "query",
                message: "fixture: access denied",
                status: 403,
              })
            );
          }
          if (state === "failed") {
            return Effect.fail(
              new MetricsError({
                kind: "decode",
                message: "fixture: malformed metrics response",
                status: 0,
              })
            );
          }
          if (state === "partial" && promql.includes("capacity_bytes")) {
            return Effect.fail(
              new MetricsError({
                kind: "query",
                message: "fixture: one metric family unavailable",
                status: 0,
              })
            );
          }
          return fakeMetrics.queryInstantLabeled({ promql });
        },
        querySeriesLabeled: (query) => {
          if (!query.promql.includes("kubelet_volume_stats_used_bytes")) {
            return fakeMetrics.querySeriesLabeled(query);
          }
          if (state === "empty") {
            return Effect.succeed([]);
          }
          if (state === "denied") {
            return Effect.fail(
              new MetricsError({
                kind: "query",
                message: "fixture: access denied",
                status: 403,
              })
            );
          }
          if (state === "failed") {
            return Effect.fail(
              new MetricsError({
                kind: "decode",
                message: "fixture: malformed metrics response",
                status: 0,
              })
            );
          }
          return fakeMetrics.querySeriesLabeled(query);
        },
      })
    );
