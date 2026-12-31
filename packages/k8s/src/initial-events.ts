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
import type { Change, WatchItem } from "./watch-event.ts";

// What a slow or partly unreadable collection sends cannot be told from a
// stream that will never finish by looking at its events, so none of them are
// judged: an attempt ends when the wire falls silent, or at a fixed age.
const IDLE_MS = 10_000;
// Longer than a server takes over any collection it will finish sending.
export const SNAPSHOT_MS = 600_000;

// Why a change leaves the snapshot unable to be trusted, if it does.
const fold = <A>(
  objects: Map<string | symbol, A>,
  identities: Identities,
  item: Change<A>
): string | undefined => {
  const identified = identify(identities, item);
  if (identified._tag === "refused") {
    return identified.reason;
  }
  if (item.type === "DELETED" && !item.ref.uid) {
    return "sent a deletion that proves nothing";
  }
  // A listed object that says nothing about which it is counts as one
  // unreadable object; a nameless change to nothing held might be to anything.
  if (
    !item.ref.name &&
    item.type !== "ADDED" &&
    (identified._tag === "untracked" || !identified.known)
  ) {
    return NAMELESS;
  }
  // Only a kind that reads an unreadable object as a row keeps a nameless one.
  const key =
    identified._tag === "object" ? identified.key : Symbol("nameless");
  if (item.type === "DELETED") {
    objects.delete(key);
  } else if (Option.isSome(item.value)) {
    objects.set(key, item.value.value);
  }
};

// The snapshot as of the end marker. A server that never sends the marker,
// such as one that ignores WatchList, publishes nothing.
export const initialSnapshot = <A>(
  items: Queue.Dequeue<WatchItem<A> | null, KubernetesError | Cause.Done>,
  path: string,
  identities: Identities,
  deadline: number
): Effect.Effect<ResourceEvent<A>, KubernetesError> => {
  const unfinished = (how: string) =>
    Effect.fail(
      kubernetesError(
        "watch",
        `the watch stream for ${path} ${how} before its initial events ended`
      )
    );
  const nextBefore = (end: number) =>
    Effect.gen(function* () {
      const left = Math.min(IDLE_MS, end - (yield* Clock.currentTimeMillis));
      if (left <= 0) {
        return yield* unfinished("ran too long");
      }
      const result = yield* Queue.take(items).pipe(
        Effect.catchIf(Cause.isDone, () => unfinished("closed")),
        Effect.timeoutOption(left)
      );
      return result._tag === "None"
        ? yield* unfinished(left < IDLE_MS ? "ran too long" : "stalled")
        : result.value;
    });
  return Effect.gen(function* () {
    const objects = new Map<string | symbol, A>();
    let item = yield* nextBefore(deadline);
    while (item?.type !== "INITIAL_END") {
      // A line with nothing to fold, such as a progress bookmark.
      if (item === null) {
        item = yield* nextBefore(deadline);
        continue;
      }
      const refusal = fold(objects, identities, item);
      if (refusal !== undefined) {
        return yield* unfinished(refusal);
      }
      item = yield* nextBefore(deadline);
    }
    return { type: "SYNC", values: [...objects.values()] };
  });
};
