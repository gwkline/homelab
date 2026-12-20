import { podLogsRestricted, PodLogsRpcs } from "@homelab/api/pod-logs";
import { Effect, Layer, Option, Semaphore, Stream } from "effect";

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

export const PodLogsRpcHandlers = Layer.mergeAll(
  PodLogsRpcs.toLayerHandler(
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
            if (podLogsRestricted(input.namespace)) {
              return Stream.succeed({
                containerRestarts: input.containerRestarts,
                lines: [],
                podUid: input.podUid,
                status: "denied" as const,
              });
            }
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
  )
);
