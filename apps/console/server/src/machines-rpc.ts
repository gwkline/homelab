import { MachinesRpcs } from "@homelab/api/machines";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
// The machine RPC surface: whole-collection streams from the shared fold
// and one metrics query per machine, against the contract both sides
// import from @homelab/api.
import { Clock, Effect, Layer, Stream } from "effect";

import { MachinesState } from "./machines-state.ts";

// The chart window the server slices.
const HISTORY_SECONDS = 24 * 60 * 60;
const STEP_SECONDS = 300;

// Percent series for one machine from kubelet's node metrics, the shape
// this cluster scrapes (ADR-005: no node-exporter).
const cpuPercent = (machine: string): string =>
  `100 * (1 - avg(rate(node_cpu_seconds_total{mode="idle", node="${machine}"}[5m])))`;

const memoryPercent = (machine: string): string =>
  `100 * (1 - node_memory_MemAvailable_bytes{node="${machine}"} / node_memory_MemTotal_bytes{node="${machine}"})`;

// Metrics are a degraded-mode fact: the load query answers with zeros
// when victoria-metrics is unreachable rather than failing the page —
// the detail page shows the k8s facts either way.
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
      return ({ machine }: { machine: string }) =>
        Stream.map(state.podChanges(machine), (pods) => ({ machine, pods }));
    })
  ),
  MachinesRpcs.toLayerHandler(
    "GetMachineLoad",
    Effect.gen(function* () {
      const vm = yield* VictoriaMetrics;
      return ({ machine }: { machine: string }) =>
        Effect.gen(function* () {
          const endSeconds = Math.floor(
            (yield* Clock.currentTimeMillis) / 1000
          );
          const startSeconds = endSeconds - HISTORY_SECONDS;
          const [cpu, memory, cpuHistory, memoryHistory] = yield* Effect.all([
            vm.queryInstant({ promql: cpuPercent(machine) }),
            vm.queryInstant({ promql: memoryPercent(machine) }),
            vm.querySeries({
              endSeconds,
              promql: cpuPercent(machine),
              startSeconds,
              stepSeconds: STEP_SECONDS,
            }),
            vm.querySeries({
              endSeconds,
              promql: memoryPercent(machine),
              startSeconds,
              stepSeconds: STEP_SECONDS,
            }),
          ]);
          return {
            cpuHistory,
            cpuPercent: cpu ?? 0,
            memoryHistory,
            memoryPercent: memory ?? 0,
          };
        }).pipe(
          Effect.catchTag("MetricsError", () =>
            Effect.succeed({
              cpuHistory: [],
              cpuPercent: 0,
              memoryHistory: [],
              memoryPercent: 0,
            })
          )
        );
    })
  )
);
