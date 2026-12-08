// The usage poll: one grouped instant query per metric family over the
// kubelet metrics this cluster actually scrapes — the same series the
// repo's own node dashboards plot (ADR-005: no node-exporter) — merged
// against the fold's own capacities.
import { MachineUsage } from "@homelab/api/machines";
import type { Machine } from "@homelab/domain/machine";
import type { MetricsError } from "@homelab/victoriametrics/errors";
import type { InstantSample } from "@homelab/victoriametrics/victoriametrics";
import { Effect, Ref, Schedule } from "effect";

import { samplesByNode } from "./machines-folds.ts";

// One grouped instant query, as the metrics boundary answers it.
export type LabeledQuery = (
  promql: string
) => Effect.Effect<readonly InstantSample[], MetricsError>;

// The poll's cadence, jittered so a page refresh that restarts many
// clients cannot align every poll onto one thundering query.
export const usageSchedule = Schedule.spaced("30 seconds").pipe(
  Schedule.jittered
);

interface UsageRefs {
  readonly machinesRef: Ref.Ref<ReadonlyMap<string, Machine>>;
  readonly usageRef: Ref.Ref<readonly MachineUsage[]>;
  readonly usageUnavailableRef: Ref.Ref<boolean>;
}

// One collection pass. A machine with no sample has no usage entry:
// absence, never a zero wearing the shape of a reading.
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
    for (const machine of machines.values()) {
      const cpuCores = cpuByNode.get(machine.name);
      const memoryBytes = memoryByNode.get(machine.name);
      const diskPercent = diskByNode.get(machine.name);
      // Skip the machine entirely when any reading is missing: a row of
      // half-real numbers is worse than an absent one.
      if (
        cpuCores === undefined ||
        memoryBytes === undefined ||
        diskPercent === undefined
      ) {
        continue;
      }
      if (machine.cpuCores <= 0 || machine.memoryBytes <= 0) {
        continue;
      }
      usage.push(
        MachineUsage.make({
          cpuPercent: Math.min(100, (100 * cpuCores) / machine.cpuCores),
          diskPercent,
          memoryPercent: Math.min(
            100,
            (100 * memoryBytes) / machine.memoryBytes
          ),
          name: machine.name,
        })
      );
    }
    yield* Ref.set(refs.usageRef, usage);
    yield* Ref.set(refs.usageUnavailableRef, false);
  });
