import {
  MachineHistoryError,
  MachineLoad,
  MachinesRpcs,
} from "@homelab/api/machines";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
// The machine RPC surface: whole-collection envelopes from the shared
// fold, and one load query per machine, against the contract both sides
// import from @homelab/api.
import { Clock, Effect, Layer } from "effect";

import { MachinesState } from "./machines-state.ts";

// The chart window the server slices.
const HISTORY_SECONDS = 24 * 60 * 60;
const STEP_SECONDS = 300;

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

export const MachinesRpcHandlers = Layer.mergeAll(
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
          const load = yield* Effect.exit(
            Effect.all([
              vm.queryInstant({ promql: cpuCores(machine) }),
              vm.queryInstant({ promql: memoryBytes(machine) }),
              vm.queryInstant({ promql: diskPercent(machine) }),
              vm.querySeries({
                endSeconds,
                promql: cpuCores(machine),
                startSeconds,
                stepSeconds: STEP_SECONDS,
              }),
              vm.querySeries({
                endSeconds,
                promql: memoryBytes(machine),
                startSeconds,
                stepSeconds: STEP_SECONDS,
              }),
              vm.querySeries({
                endSeconds,
                promql: diskPercent(machine),
                startSeconds,
                stepSeconds: STEP_SECONDS,
              }),
            ])
          );
          if (load._tag === "Failure") {
            // Metrics are a degraded-mode fact the page states plainly:
            // the machine's Kubernetes facts still render.
            return MachineLoad.make({ _tag: "unavailable" });
          }
          const [cpu, memory, disk, cpuHistory, memoryHistory, diskHistory] =
            load.value;
          // VictoriaMetrics answered but this machine has no samples:
          // a distinct state from "unreachable", so the page says "no
          // data for this machine" instead of guessing.
          if (cpu === null || memory === null || disk === null) {
            return MachineLoad.make({ _tag: "no-data" });
          }
          const capacity = yield* Effect.map(state.machines, (watch) =>
            watch.machines.find((entry) => entry.name === machine)
          );
          if (capacity === undefined || capacity.cpuCores <= 0) {
            return MachineLoad.make({ _tag: "no-data" });
          }
          const cpuPercent = (100 * cpu) / capacity.cpuCores;
          const memoryPercent =
            capacity.memoryBytes > 0
              ? (100 * memory) / capacity.memoryBytes
              : null;
          if (memoryPercent === null) {
            return MachineLoad.make({ _tag: "no-data" });
          }
          return MachineLoad.make({
            _tag: "ok",
            cpuHistory,
            cpuPercent,
            diskHistory,
            diskPercent: disk,
            memoryHistory,
            memoryPercent,
          });
        });
    })
  )
);
