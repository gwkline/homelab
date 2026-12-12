import { Effect } from "effect";

import { decodeWatchLine } from "./decode.ts";
import { kubernetesError } from "./errors.ts";
import type { KubernetesError, ResourceEvent } from "./errors.ts";

// A watch line becomes an event, an ERROR envelope becomes a typed
// failure, and a single undecodable object is skipped with a warning: one
// malformed object must not end or loop the watch.
export const eventFor = <A>(
  line: string,
  decode: (json: unknown) => Effect.Effect<A, KubernetesError>
): Effect.Effect<ResourceEvent<A> | null, KubernetesError> =>
  Effect.flatMap(decodeWatchLine(line), (watch) => {
    if (watch.type === "ERROR") {
      const code = watch.object.code ?? 0;
      return Effect.fail(
        kubernetesError(
          "watch",
          code === 410
            ? "the watch resourceVersion expired; re-listing"
            : "the watch errored",
          code
        )
      );
    }
    return Effect.matchEffect(decode(watch.object), {
      onFailure: (error) =>
        Effect.as(
          Effect.logWarning(`skipping an undecodable object: ${error.message}`),
          null
        ),
      onSuccess: (value) =>
        Effect.succeed<ResourceEvent<A>>({ type: watch.type, value }),
    });
  });
