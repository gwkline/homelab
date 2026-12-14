// slop: shared machine RPC module holds legacy handlers and the additive bounded log RPC
import {
  MachineHistoryError,
  MachineLoad,
  MachinesRpcs,
} from "@homelab/api/machines";
import type { SeriesPoint } from "@homelab/domain/series";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
// The machine RPC surface: whole-collection envelopes from the shared
// fold, and one load query per machine, against the contract both sides
// import from @homelab/api.
import { Clock, Effect, Layer, Option, Semaphore, Stream } from "effect";
import type { Exit } from "effect";

import { MachinesState } from "./machines-state.ts";

const MAX_LOG_RPC_BYTES = 512 * 1024;
const MAX_LOG_FRAME_BYTES = Math.floor((MAX_LOG_RPC_BYTES - 32 * 1024) / 2);

const jsonStringBytes = (value: string): number => {
  let bytes = 2;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (character === '"' || character === "\\") {
      bytes += 2;
    } else if (
      codePoint < 0x20 ||
      (codePoint >= 0xd8_00 && codePoint <= 0xdf_ff)
    ) {
      bytes += 6;
    } else if (codePoint <= 0x7f) {
      bytes += 1;
    } else if (codePoint <= 0x7_ff) {
      bytes += 2;
    } else if (codePoint <= 0xff_ff) {
      bytes += 3;
    } else {
      bytes += 4;
    }
  }
  return bytes;
};

const podLogFrameBytes = (frame: {
  readonly containerRestarts: number;
  readonly lines: readonly { readonly at: number; readonly line: string }[];
  readonly podUid: string;
}): number =>
  256 +
  String(frame.containerRestarts).length +
  jsonStringBytes(frame.podUid) +
  frame.lines.reduce(
    (total, line) =>
      total + 32 + String(line.at).length + jsonStringBytes(line.line),
    Math.max(0, frame.lines.length - 1)
  );

const podLogErrorStatus = (
  previous: boolean,
  status: number
): "denied" | "previous-missing" | "unavailable" => {
  if (status === 401 || status === 403) {
    return "denied";
  }
  if (previous && (status === 400 || status === 404)) {
    return "previous-missing";
  }
  return "unavailable";
};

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
    "WatchPodLogs",
    Effect.gen(function* () {
      const state = yield* MachinesState;
      const logSemaphore = yield* Semaphore.make(3);
      return (input: {
        container: string;
        containerRestarts: number;
        follow: boolean;
        name: string;
        namespace: string;
        podUid: string;
        previous: boolean;
        tailLines: number;
      }) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const observations = state.podDetailChanges(
              input.namespace,
              input.name
            );
            const initial = yield* observations.pipe(
              Stream.filter(
                (watch) =>
                  watch.availability !== "loading" || watch.status !== "live"
              ),
              Stream.runHead
            );
            const initialContainer = Option.isSome(initial)
              ? [
                  ...(initial.value.pod?.containers ?? []),
                  ...(initial.value.pod?.initContainers ?? []),
                ].find((container) => container.name === input.container)
              : undefined;
            if (
              Option.isNone(initial) ||
              initial.value.status !== "live" ||
              initial.value.availability !== "found" ||
              initial.value.pod?.uid !== input.podUid ||
              initialContainer?.restarts !== input.containerRestarts
            ) {
              return Stream.succeed({
                containerRestarts: input.containerRestarts,
                lines: [],
                podUid: input.podUid,
                status: "unavailable" as const,
              });
            }
            const identityChanged = observations.pipe(
              Stream.filter((watch) => watch.availability !== "loading"),
              Stream.drop(1),
              Stream.filter(
                (watch) =>
                  watch.status !== "live" ||
                  watch.availability !== "found" ||
                  watch.pod?.uid !== input.podUid ||
                  [
                    ...(watch.pod?.containers ?? []),
                    ...(watch.pod?.initContainers ?? []),
                  ].find((container) => container.name === input.container)
                    ?.restarts !== input.containerRestarts
              ),
              Stream.runHead,
              Effect.asVoid
            );
            if (state.podLogs === undefined) {
              return Stream.succeed({
                containerRestarts: input.containerRestarts,
                lines: [],
                podUid: input.podUid,
                status: "unavailable" as const,
              });
            }
            const source = state.podLogs({
              container: input.container,
              follow: input.follow,
              namespace: input.namespace,
              pod: input.name,
              previous: input.previous,
              tailLines: input.tailLines,
            });
            let latestLines: { at: number; line: string }[] = [];
            let projectedBytes = 0;
            let observedLines = 0;
            const frames = source.pipe(
              Stream.mapEffect((line) =>
                Effect.sync(() => {
                  observedLines += 1;
                  const lines = [
                    ...latestLines,
                    { at: line.at, line: line.line },
                  ].slice(-input.tailLines);
                  const frame = {
                    containerRestarts: input.containerRestarts,
                    lines,
                    podUid: input.podUid,
                    status: "live" as const,
                  };
                  latestLines = lines;
                  if (observedLines % 25 !== 0) {
                    return null;
                  }
                  // Reserve extra room for the RPC envelope and NDJSON framing.
                  const encodedBytes = podLogFrameBytes(frame) + 256;
                  if (projectedBytes + encodedBytes > MAX_LOG_FRAME_BYTES) {
                    return null;
                  }
                  projectedBytes += encodedBytes;
                  return frame;
                })
              ),
              Stream.filter(
                (frame): frame is NonNullable<typeof frame> => frame !== null
              )
            );
            const followed = input.follow
              ? Stream.concat(
                  frames,
                  Stream.succeed({
                    containerRestarts: input.containerRestarts,
                    lines: latestLines,
                    podUid: input.podUid,
                    status: "stale" as const,
                  })
                )
              : frames;
            const result = Stream.catchTag(
              followed,
              "KubernetesError",
              (error) =>
                Stream.succeed({
                  containerRestarts: input.containerRestarts,
                  lines: [],
                  podUid: input.podUid,
                  status: podLogErrorStatus(input.previous, error.status),
                })
            ).pipe(Stream.interruptWhen(identityChanged));
            return Stream.scoped(
              Stream.fromEffect(logSemaphore.takeScoped(1)).pipe(
                Stream.flatMap(() => result)
              )
            );
          })
        );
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
                    stepSeconds: STEP_SECONDS,
                  })
                ),
                Effect.exit(
                  vm.querySeries({
                    endSeconds,
                    promql: memoryBytes(machine),
                    startSeconds,
                    stepSeconds: STEP_SECONDS,
                  })
                ),
                Effect.exit(
                  vm.querySeries({
                    endSeconds,
                    promql: diskPercent(machine),
                    startSeconds,
                    stepSeconds: STEP_SECONDS,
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
          });
        });
    })
  )
);
