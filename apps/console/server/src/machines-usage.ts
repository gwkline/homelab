// The usage poll: one grouped instant query per metric family over the
// kubelet metrics this cluster actually scrapes — the same series the
// repo's own node dashboards plot (ADR-005: no node-exporter) — merged
// against the fold's own capacities.
//
// Three honesty rules, each with a test:
// - A machine with no sample for one reading still shows the others;
//   presence is per reading, never per row.
// - A reading over capacity is not clamped: clamping shows a number
//   that was never measured. It becomes a logged issue the list
//   renders as an error state.
// - If a whole family fails, the usage section degrades as one:
//   three columns with mixed confidence would read as more certain
//   than they are.
import { MachineUsageIssue as UsageIssue } from "@homelab/api/machines";
import type {
  MachineUsage,
  MachineUsageIssue,
  TrendSample,
} from "@homelab/api/machines";
import type { Machine } from "@homelab/domain/machine";
import type { SeriesPoint } from "@homelab/domain/series";
import type { MetricsError } from "@homelab/victoriametrics/errors";
import type { InstantSample } from "@homelab/victoriametrics/victoriametrics";
import { Effect, Ref, Schedule } from "effect";
import type { Scope } from "effect";

import { nowIso, nowSeconds } from "./dev-clock.ts";
import { samplesByNode } from "./machines-folds.ts";

// One grouped instant query, as the metrics boundary answers it.
export type LabeledQuery = (
  promql: string
) => Effect.Effect<readonly InstantSample[], MetricsError>;

interface UsageRefs {
  readonly machinesRef: Ref.Ref<ReadonlyMap<string, Machine>>;
  readonly usageRef: Ref.Ref<readonly MachineUsage[]>;
  readonly usageIssuesRef: Ref.Ref<readonly MachineUsageIssue[]>;
  readonly usageUnavailableRef: Ref.Ref<boolean>;
  readonly usageUpdateRef: Ref.Ref<string | null>;
}

// One reading, as a percent. CPU cores and memory bytes scale against
// the machine's capacity; disk arrives already a percent. Over capacity
// is an issue, not a number.
const reading = (
  machine: Machine,
  value: number | undefined,
  field: "cpu" | "memory" | "disk",
  capacity: number | null
): {
  readonly percent?: number;
  readonly issue?: MachineUsageIssue;
} => {
  if (value === undefined) {
    return {};
  }
  const percent = capacity === null ? value : (100 * value) / capacity;
  if (capacity !== null && capacity <= 0) {
    return {};
  }
  if (percent > 100) {
    return {
      issue: UsageIssue.make({ field, name: machine.name, value: percent }),
    };
  }
  return { percent };
};

// One collection pass. Each reading is decided alone; a machine keeps
// whichever of CPU, memory and disk actually answered.
export const collectUsageOnce = (
  query: LabeledQuery,
  refs: UsageRefs
): Effect.Effect<void, MetricsError> =>
  Effect.gen(function* () {
    const [cpuSamples, memorySamples, diskSamples] = yield* Effect.all([
      query(
        'sum by (node) (rate(container_cpu_usage_seconds_total{id="/"}[5m]))'
      ),
      query('sum by (node) (container_memory_working_set_bytes{id="/"})'),
      query(
        "max by (node) (100 * (1 - kubelet_volume_stats_available_bytes / kubelet_volume_stats_capacity_bytes))"
      ),
    ]);
    const cpuByNode = samplesByNode(cpuSamples);
    const memoryByNode = samplesByNode(memorySamples);
    const diskByNode = samplesByNode(diskSamples);
    const machines = yield* Ref.get(refs.machinesRef);
    const usage: MachineUsage[] = [];
    const issues: MachineUsageIssue[] = [];
    for (const machine of machines.values()) {
      // ADR-005: kubelet_volume_stats reports the whole node filesystem
      // per claim, and only exists on nodes that have one — a node with
      // no PersistentVolumeClaim has no disk reading at all.
      const cpu = reading(
        machine,
        cpuByNode.get(machine.name),
        "cpu",
        machine.cpuCores
      );
      const memory = reading(
        machine,
        memoryByNode.get(machine.name),
        "memory",
        machine.memoryBytes
      );
      const disk = reading(machine, diskByNode.get(machine.name), "disk", null);
      for (const found of [cpu, memory, disk]) {
        if (found.issue !== undefined) {
          issues.push(found.issue);
          yield* Effect.logWarning(
            `usage reading over capacity for ${found.issue.name} ` +
              `(${found.issue.field}: ${found.issue.value.toFixed(1)}% of capacity) — ` +
              "the query or the node's capacity is wrong"
          );
        }
      }
      const entry: MachineUsage = {
        cpuPercent: cpu.percent,
        diskPercent: disk.percent,
        memoryPercent: memory.percent,
        name: machine.name,
      };
      if (
        entry.cpuPercent !== undefined ||
        entry.memoryPercent !== undefined ||
        entry.diskPercent !== undefined
      ) {
        usage.push(entry);
      }
    }
    yield* Ref.set(refs.usageRef, usage);
    yield* Ref.set(refs.usageIssuesRef, issues);
    yield* Ref.set(refs.usageUnavailableRef, false);
    yield* Ref.set(refs.usageUpdateRef, nowIso());
  });

// The poll's cadence, jittered so a page refresh that restarts many
// clients cannot align every poll onto one thundering query.
export const usageSchedule = Schedule.spaced("30 seconds").pipe(
  Schedule.jittered
);

// -- The cluster usage trend --

// One ranged series query, as the metrics boundary answers it.
type SeriesQuery = (
  promql: string,
  window: { readonly hours: number; readonly stepSeconds: number }
) => Effect.Effect<readonly SeriesPoint[], MetricsError>;

// The trend's window and step: six hours at the same five-minute step
// the instant queries' rates are computed over, so the sparkline and the
// current reading tell one continuous story.
const TREND_HOURS = 6;
const TREND_STEP_SECONDS = 300;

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

export interface TrendRefs {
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
    const [cpuResult, memoryResult] = yield* Effect.all([
      Effect.result(
        query('sum(rate(container_cpu_usage_seconds_total{id="/"}[5m]))', {
          hours: TREND_HOURS,
          stepSeconds: TREND_STEP_SECONDS,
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
          hours: TREND_HOURS,
          stepSeconds: TREND_STEP_SECONDS,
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
    yield* Ref.update(refs.trendRef, (previous) => ({
      cpu:
        cpuResult._tag === "Success"
          ? trendOf(cpuResult.success, totalCores)
          : previous.cpu,
      cpuStale: cpuResult._tag === "Failure",
      memory:
        memoryResult._tag === "Success"
          ? trendOf(memoryResult.success, totalBytes)
          : previous.memory,
      memoryStale: memoryResult._tag === "Failure",
    }));
  });

// The trend poll is slower than the usage poll: a sparkline's shape
// barely moves in thirty seconds, and the range query costs more than
// the instants do.
const trendSchedule = Schedule.spaced("5 minutes").pipe(Schedule.jittered);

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
  collectTrendOnce((promql, window) => {
    // The window's bounds read the clock BY DESIGN, pinnable for the
    // archive: a server-side poll asks for "the last six hours"; only
    // a render is forbidden that read.
    const endSeconds = nowSeconds();
    return vm.querySeries({
      endSeconds,
      promql,
      startSeconds: endSeconds - window.hours * 3600 - window.stepSeconds,
      stepSeconds: window.stepSeconds,
    });
  }, refs).pipe(
    Effect.tapError((error) =>
      Effect.logWarning(`usage trend unavailable: ${JSON.stringify(error)}`)
    ),
    Effect.andThen(publish),
    Effect.repeat(trendSchedule),
    Effect.forkScoped
  );
