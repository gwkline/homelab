import { Effect, Option } from "effect";

import { decodeWatchLine, objectRef } from "./decode.ts";
import type { ObjectRef } from "./decode.ts";
import { kubernetesError } from "./errors.ts";
import type { KubernetesError } from "./errors.ts";

// The bookmark that says every object held at connect time has been sent.
interface InitialEnd {
  readonly type: "INITIAL_END";
}

export interface Change<A> {
  readonly ref: ObjectRef;
  readonly type: "ADDED" | "MODIFIED" | "DELETED";
  // None for an object the kind's decoder rejects.
  readonly value: Option.Option<A>;
  // False also for one the decoder only keeps a placeholder for.
  readonly readable: boolean;
}

export type WatchItem<A> = Change<A> | InitialEnd;

// A watch line becomes an event, an ERROR envelope becomes a typed
// failure, and a single undecodable object is logged and keeps only its
// identity: one malformed object must not end or loop the watch.
export const eventFor = <A>(
  line: string,
  decode: (json: unknown) => Effect.Effect<A, KubernetesError>,
  readable: (json: unknown) => boolean = () => true
): Effect.Effect<WatchItem<A> | null, KubernetesError> =>
  Effect.flatMap(
    decodeWatchLine(line),
    (watch): Effect.Effect<WatchItem<A> | null, KubernetesError> => {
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
      if (watch.type === "BOOKMARK") {
        const ends =
          watch.object.metadata.annotations?.["k8s.io/initial-events-end"];
        if (ends !== "true") {
          return Effect.succeed(null);
        }
        // Without one the marker does not say what the snapshot is current to.
        return watch.object.metadata.resourceVersion
          ? Effect.succeed({ type: "INITIAL_END" })
          : Effect.fail(
              kubernetesError(
                "watch",
                "the initial events ended without a resourceVersion"
              )
            );
      }
      const change = (value: Option.Option<A>): Change<A> => ({
        readable: Option.isSome(value) && readable(watch.object),
        ref: objectRef(watch.object),
        type: watch.type,
        value,
      });
      return Effect.matchEffect(decode(watch.object), {
        onFailure: (error) =>
          Effect.as(
            Effect.logWarning(
              `skipping an undecodable object: ${error.message}`
            ),
            change(Option.none<A>())
          ),
        onSuccess: (value) => Effect.succeed(change(Option.some(value))),
      });
    }
  );
