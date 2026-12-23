import { Effect, Option, Schema, Stream } from "effect";

import type { KindTools, KubeEnv } from "./kind-tools.ts";
import { ScenarioError } from "./scenario-error.ts";

export const crashyPods =
  "/api/v1/namespaces/sandbox/pods?fieldSelector=metadata.name%3Dcrashy";

const CrashyPod = Schema.Struct({
  metadata: Schema.Struct({ name: Schema.String }),
  status: Schema.optionalKey(
    Schema.Struct({
      containerStatuses: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            name: Schema.String,
            state: Schema.optionalKey(
              Schema.Struct({
                waiting: Schema.optionalKey(
                  Schema.Struct({ reason: Schema.optionalKey(Schema.String) })
                ),
              })
            ),
          })
        )
      ),
    })
  ),
});

export const readSnapshot = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      items: Schema.Array(CrashyPod),
      metadata: Schema.Struct({ resourceVersion: Schema.NonEmptyString }),
    })
  )
);
const readEvent = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ object: Schema.Unknown, type: Schema.String })
  )
);
const readPod = Schema.decodeUnknownEffect(CrashyPod);

export const isBackOff = (pod: typeof CrashyPod.Type) =>
  pod.metadata.name === "crashy" &&
  (pod.status?.containerStatuses?.some(
    (status) =>
      status.name === "main" &&
      status.state?.waiting?.reason === "CrashLoopBackOff"
  ) ??
    false);

export const observeCrashy = Effect.fnUntraced(function* (
  tools: KindTools["Service"],
  seconds: number,
  env: KubeEnv,
  resourceVersion: string
) {
  const url = `${crashyPods}&watch=true&resourceVersion=${encodeURIComponent(resourceVersion)}&timeoutSeconds=${seconds}`;
  const missing = new ScenarioError({
    message: `did not observe crashy in CrashLoopBackOff within ${seconds}s`,
  });
  const match = yield* tools.watch(url, seconds, env).pipe(
    Stream.filter((line) => line.trim() !== ""),
    Stream.mapEffect(
      Effect.fnUntraced(function* (line) {
        const event = yield* readEvent(line);
        if (event.type === "ERROR") {
          return yield* new ScenarioError({
            message: "the API server rejected the crashy watch",
          });
        }
        if (event.type !== "ADDED" && event.type !== "MODIFIED") {
          return false;
        }
        return isBackOff(yield* readPod(event.object));
      })
    ),
    Stream.filter(Boolean),
    Stream.runHead,
    Effect.timeoutOrElse({
      duration: `${seconds} seconds`,
      orElse: () => Effect.fail(missing),
    })
  );
  if (Option.isNone(match)) {
    return yield* missing;
  }
});
