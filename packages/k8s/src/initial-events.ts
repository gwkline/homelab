// A WatchList's initial events, folded into one snapshot: whatever changed
// while it was being sent is already evidence, so the first reading has it.
// An object that does not decode is left out, as it is once live, so one
// cannot keep its whole feed from going live. A change that cannot be told
// apart fails the attempt: guessing could drop a failure.
import { Cause, Clock, Effect, Option, Queue } from "effect";

import { kubernetesError } from "./errors.ts";
import type { KubernetesError, ResourceEvent } from "./errors.ts";
import { identify, NAMELESS } from "./identities.ts";
import type { Identities } from "./identities.ts";
import type { WatchItem } from "./watch-event.ts";

// Without progress, not in all: a large collection takes as long as it takes.
// Progress is an object that decodes, added or deleted for the first time,
// which a collection runs out of; repeats, updates and objects no decoder
// reads could go on for ever.
const IDLE_MS = 10_000;

// The snapshot as of the end marker. A server that never sends the marker,
// such as one that ignores WatchList, publishes nothing.
export const initialSnapshot = <A>(
  items: Queue.Dequeue<WatchItem<A>, KubernetesError | Cause.Done>,
  path: string,
  identities: Identities
): Effect.Effect<ResourceEvent<A>, KubernetesError> => {
  const unfinished = (how: string) =>
    Effect.fail(
      kubernetesError(
        "watch",
        `the watch stream for ${path} ${how} before its initial events ended`
      )
    );
  const takeBefore = (deadline: number) =>
    Effect.gen(function* () {
      const left = deadline - (yield* Clock.currentTimeMillis);
      if (left <= 0) {
        return yield* unfinished("stalled");
      }
      const result = yield* Queue.take(items).pipe(
        Effect.catchIf(Cause.isDone, () => unfinished("closed")),
        Effect.timeoutOption(left)
      );
      return result._tag === "None"
        ? yield* unfinished("stalled")
        : result.value;
    });
  return Effect.gen(function* () {
    const objects = new Map<string, A>();
    const seen = new Set<string>();
    let progressed = yield* Clock.currentTimeMillis;
    let item = yield* takeBefore(progressed + IDLE_MS);
    while (item.type !== "INITIAL_END") {
      const identified = identify(identities, item);
      if (identified._tag === "refused") {
        return yield* unfinished(identified.reason);
      }
      if (item.type === "DELETED" && !item.ref.uid) {
        return yield* unfinished("sent a deletion that proves nothing");
      }
      // Skipping an addition that neither decodes nor says which object it
      // is loses nothing; any other unnamed change might.
      if (
        identified._tag === "unnamed" &&
        !(item.type === "ADDED" && Option.isNone(item.value))
      ) {
        return yield* unfinished(NAMELESS);
      }
      if (identified._tag === "object") {
        const { key } = identified;
        const mark = `${item.type === "DELETED"} ${item.ref.uid ?? ""} ${key}`;
        if (item.type !== "MODIFIED" && item.readable && !seen.has(mark)) {
          seen.add(mark);
          progressed = yield* Clock.currentTimeMillis;
        }
        if (item.type === "DELETED") {
          objects.delete(key);
        } else if (Option.isSome(item.value)) {
          objects.set(key, item.value.value);
        }
      }
      item = yield* takeBefore(progressed + IDLE_MS);
    }
    return { type: "SYNC", values: [...objects.values()] };
  });
};
