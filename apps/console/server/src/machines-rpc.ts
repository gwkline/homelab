// slop: shared machine RPC module holds legacy handlers and the additive bounded log RPC
import { NodeFileSystem } from "@effect/platform-node";
import {
  MachineHistoryError,
  MachineLoad,
  MachinesRpcs,
  machineHistoryStepSeconds,
} from "@homelab/api/machines";
import type { SeriesPoint } from "@homelab/domain/series";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
// The machine RPC surface: whole-collection envelopes from the shared
// fold, and one load query per machine, against the contract both sides
// import from @homelab/api.
import { Clock, Effect, Layer } from "effect";
import type { Exit } from "effect";

import { readFleetSnapshot } from "./fleet-snapshot.ts";
import { MachinesState } from "./machines-state.ts";

// The chart window the server slices.
const HISTORY_SECONDS = 24 * 60 * 60;

// Per-machine history over the kubelet families the cluster scrapes —
// the same series the repo's node dashboards plot (ADR-005: no
// node-exporter). The machine name comes from the fold's known
// machines (validated below), so it cannot smuggle PromQL.
const cpuCores = (machine: string): string =>
  `sum(rate(container_cpu_usage_seconds_total{id="/", node="${machine}"}[5m]))`;

const memoryBytes = (machine: string): string =>
  `sum(container_memory_working_set_bytes{id="/", node="${machine}"})`;

const diskPercent = (machine: string): string =>
  `max(100 * (1 - kubelet_volume_stats_available_bytes{node="${machine}"} / kubelet_volume_stats_capacity_bytes{node="${machine}"}))`;

const metric = (
  exit: Exit.Exit<number | null, unknown>,
  divisor: number
): typeof MachineLoad.Type.cpu => {
  if (exit._tag === "Failure") {
    return { _tag: "failed" };
  }
  if (exit.value === null) {
    return { _tag: "no-samples" };
  }
  if (divisor <= 0) {
    return { _tag: "failed" };
  }
  return { _tag: "ok", value: (100 * exit.value) / divisor };
};
const history = (
  exit: Exit.Exit<readonly SeriesPoint[], unknown>
): typeof MachineLoad.Type.cpuHistory => {
  if (exit._tag === "Failure") {
    return { _tag: "failed" };
  }
  if (exit.value.length === 0) {
    return { _tag: "no-samples" };
  }
  return { _tag: "ok", points: exit.value };
};
const diskMetric = (
  exit: Exit.Exit<number | null, unknown>
): typeof MachineLoad.Type.disk => {
  if (exit._tag === "Failure") {
    return { _tag: "failed" };
  }
  if (exit.value === null) {
    return { _tag: "no-samples" };
  }
  return { _tag: "ok", value: exit.value };
};

export const MachinesRpcHandlers = Layer.mergeAll(
  MachinesRpcs.toLayerHandler(
    "GetMachineFleetSnapshot",
    Effect.succeed(() =>
      readFleetSnapshot.pipe(Effect.provide(NodeFileSystem.layer))
    )
  ),
  MachinesRpcs.toLayerHandler(
    "WatchMachines",
    Effect.gen(function* () {
      const state = yield* MachinesState;
      return () => state.machineChanges;
    })
  ),
  MachinesRpcs.toLayerHandler(
    "WatchMachinePods",
    Effect.gen(function* () {
      const state = yield* MachinesState;
      return ({ machine }: { machine: string }) => state.podChanges(machine);
    })
  ),
  MachinesRpcs.toLayerHandler(
    "WatchPods",
    Effect.gen(function* () {
      const state = yield* MachinesState;
      return () => state.allPodChanges;
    })
  ),
  MachinesRpcs.toLayerHandler(
    "WatchPod",
    Effect.gen(function* () {
      const state = yield* MachinesState;
      return ({ namespace, name }: { namespace: string; name: string }) =>
        state.podDetailChanges(namespace, name);
    })
  ),
  MachinesRpcs.toLayerHandler(
    "GetMachineLoad",
    Effect.gen(function* () {
      const state = yield* MachinesState;
      const vm = yield* VictoriaMetrics;
      return ({ machine }: { machine: string }) =>
        Effect.gen(function* () {
          // The name must be a machine the fold knows: an unknown name
          // fails typed, and a validated name cannot carry PromQL.
          const known = yield* Effect.map(state.machines, (watch) =>
            watch.machines.some((entry) => entry.name === machine)
          );
          if (!known) {
            return yield* new MachineHistoryError({ machine });
          }

          const endSeconds = Math.floor(
            (yield* Clock.currentTimeMillis) / 1000
          );
          const startSeconds = endSeconds - HISTORY_SECONDS;
          const [cpu, memory, disk, cpuHistory, memoryHistory, diskHistory] =
            yield* Effect.all(
              [
                Effect.exit(vm.queryInstant({ promql: cpuCores(machine) })),
                Effect.exit(vm.queryInstant({ promql: memoryBytes(machine) })),
                Effect.exit(vm.queryInstant({ promql: diskPercent(machine) })),
                Effect.exit(
                  vm.querySeries({
                    endSeconds,
                    promql: cpuCores(machine),
                    startSeconds,
                    stepSeconds: machineHistoryStepSeconds,
                  })
                ),
                Effect.exit(
                  vm.querySeries({
                    endSeconds,
                    promql: memoryBytes(machine),
                    startSeconds,
                    stepSeconds: machineHistoryStepSeconds,
                  })
                ),
                Effect.exit(
                  vm.querySeries({
                    endSeconds,
                    promql: diskPercent(machine),
                    startSeconds,
                    stepSeconds: machineHistoryStepSeconds,
                  })
                ),
              ],
              { concurrency: 6 }
            );
          const capacity = yield* Effect.map(state.machines, (watch) =>
            watch.machines.find((entry) => entry.name === machine)
          );
          return MachineLoad.make({
            cpu:
              capacity === undefined
                ? { _tag: "failed" }
                : metric(cpu, capacity.cpuCores),
            cpuHistory: history(cpuHistory),
            disk: diskMetric(disk),
            diskHistory: history(diskHistory),
            memory:
              capacity === undefined
                ? { _tag: "failed" }
                : metric(memory, capacity.memoryBytes),
            memoryHistory: history(memoryHistory),
            queriedAt: endSeconds * 1000,
          });
        });
    })
  )
);
