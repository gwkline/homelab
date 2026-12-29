import type { TrendSample } from "@homelab/api/machines";
import type { Machine } from "@homelab/domain/machine";
import type { SeriesPoint } from "@homelab/domain/series";
import type { MetricsError } from "@homelab/victoriametrics/errors";
import { Effect, Ref, Schedule } from "effect";
import type { Scope } from "effect";

import { nowSeconds } from "./dev-clock.ts";

// -- The cluster usage trend --

// One ranged series query, as the metrics boundary answers it.
type SeriesQuery = (
  promql: string,
  window: { readonly hours: number; readonly stepSeconds: number }
) => Effect.Effect<readonly SeriesPoint[], MetricsError>;

// The initial history is six hours. Follow-up reads use a short overlap
// at the source scrape cadence and merge into that bounded window.
const TREND_HOURS = 6;
const TREND_REFRESH_HOURS = 0.1;
const TREND_STEP_SECONDS = 30;
const TREND_RETENTION_MS = TREND_HOURS * 60 * 60 * 1000;

// The trend samples of one family: the cluster's total usage scaled
// against the cluster's own capacity, point by point. Capacity is the
// fold's current knowledge — the percent series is honest against what
// the cluster says it has now, which is the only capacity the page can
// show alongside it.
const trendOf = (
  points: readonly SeriesPoint[],
  capacity: number
): readonly TrendSample[] => {
  if (capacity <= 0) {
    return [];
  }
  return points.map((point) => ({
    at: point.at,
    value: (100 * point.value) / capacity,
  }));
};

export const mergeTrendSamples = (
  previous: readonly TrendSample[],
  incoming: readonly TrendSample[],
  now: number
): readonly TrendSample[] => {
  const cutoff = now - TREND_RETENTION_MS;
  const byTimestamp = new Map(
    previous
      .filter((sample) => sample.at >= cutoff && sample.at <= now)
      .map((sample) => [sample.at, sample])
  );
  for (const sample of incoming) {
    if (sample.at >= cutoff && sample.at <= now) {
      byTimestamp.set(sample.at, sample);
    }
  }
  return [...byTimestamp.values()].toSorted(
    (left, right) => left.at - right.at
  );
};

export interface TrendRefs {
  readonly initializedRef: Ref.Ref<boolean>;
  readonly machinesRef: Ref.Ref<ReadonlyMap<string, Machine>>;
  readonly trendRef: Ref.Ref<{
    readonly cpu: readonly TrendSample[];
    readonly memory: readonly TrendSample[];
    readonly cpuStale: boolean;
    readonly memoryStale: boolean;
  }>;
}

// One trend pass: two range queries — the cluster's total CPU cores
// and total memory bytes — each scaled to a percent of the totals the
// fold knows. A trend failure is logged and leaves the last trend in
// place: a sparkline that stops moving is honest, one that empties
// itself on a hiccup is not.
export const collectTrendOnce = (
  query: SeriesQuery,
  refs: TrendRefs
): Effect.Effect<void, MetricsError> =>
  Effect.gen(function* () {
    const initial = !(yield* Ref.get(refs.initializedRef));
    const window = {
      hours: initial ? TREND_HOURS : TREND_REFRESH_HOURS,
      stepSeconds: TREND_STEP_SECONDS,
    };
    const [cpuResult, memoryResult] = yield* Effect.all([
      Effect.result(
        query('sum(rate(container_cpu_usage_seconds_total{id="/"}[5m]))', {
          ...window,
        }).pipe(
          Effect.tapError((error) =>
            Effect.logWarning(
              `CPU usage trend unavailable: ${JSON.stringify(error)}`
            )
          )
        )
      ),
      Effect.result(
        query('sum(container_memory_working_set_bytes{id="/"})', {
          ...window,
        }).pipe(
          Effect.tapError((error) =>
            Effect.logWarning(
              `memory usage trend unavailable: ${JSON.stringify(error)}`
            )
          )
        )
      ),
    ]);
    const machines = yield* Ref.get(refs.machinesRef);
    let totalCores = 0;
    let totalBytes = 0;
    for (const machine of machines.values()) {
      totalCores += machine.cpuCores;
      totalBytes += machine.memoryBytes;
    }
    const now = (yield* nowSeconds) * 1000;
    if (cpuResult._tag === "Success" || memoryResult._tag === "Success") {
      yield* Ref.set(refs.initializedRef, true);
    }
    yield* Ref.update(refs.trendRef, (current) => ({
      cpu:
        cpuResult._tag === "Success"
          ? mergeTrendSamples(
              current.cpu,
              trendOf(cpuResult.success, totalCores),
              now
            )
          : current.cpu,
      cpuStale: cpuResult._tag === "Failure",
      memory:
        memoryResult._tag === "Success"
          ? mergeTrendSamples(
              current.memory,
              trendOf(memoryResult.success, totalBytes),
              now
            )
          : current.memory,
      memoryStale: memoryResult._tag === "Failure",
    }));
  });

// The source scrape interval is thirty seconds. Short, overlapping range
// refreshes make new real samples visible without rescanning six hours.
// Queries end on step boundaries. Waiting less than a full step can
// repeat the previous window and leave the chart unchanged for two polls.
const trendSchedule = Schedule.spaced(`${TREND_STEP_SECONDS} seconds`);

// The trend poll as the state layer runs it: the window's bounds from
// the clock (the server may read it; renders never do), the failure
// logged with the last trend kept, every pass publishing the envelope.
// The metrics boundary as this poll needs it: the one method it calls,
// structurally, so the service's full type never has to travel here.
interface SeriesBoundary {
  readonly querySeries: (query: {
    readonly endSeconds: number;
    readonly promql: string;
    readonly startSeconds: number;
    readonly stepSeconds: number;
  }) => Effect.Effect<readonly SeriesPoint[], MetricsError>;
}

export const forkTrendPoll = (
  vm: SeriesBoundary,
  refs: TrendRefs,
  publish: Effect.Effect<void>
): Effect.Effect<void, never, Scope.Scope> =>
  collectTrendOnce(
    (promql, window) =>
      Effect.flatMap(nowSeconds, (now) => {
        // The window's bounds read the clock BY DESIGN, pinnable for the
        // archive: a server-side poll asks for "the last six hours"; only
        // a render is forbidden that read.
        const endSeconds =
          Math.floor(now / TREND_STEP_SECONDS) * TREND_STEP_SECONDS;
        return vm.querySeries({
          endSeconds,
          promql,
          startSeconds: endSeconds - window.hours * 3600 - window.stepSeconds,
          stepSeconds: window.stepSeconds,
        });
      }),
    refs
  ).pipe(
    Effect.tapError((error) =>
      Effect.logWarning(`usage trend unavailable: ${JSON.stringify(error)}`)
    ),
    Effect.andThen(publish),
    Effect.repeat(trendSchedule),
    Effect.forkScoped
  );
