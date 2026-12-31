// A WatchList's initial events, folded into one snapshot: whatever changed
// while it was being sent is already evidence, so the first reading has it.
import { Cause, Effect, Queue } from "effect";
import type { Duration } from "effect";

import { kubernetesError } from "./errors.ts";
import type { KubernetesError, ResourceEvent } from "./errors.ts";
import type { Change, WatchItem } from "./watch-event.ts";

interface Held<A> {
  readonly uid: string | undefined;
  readonly value: A;
}

// Objects are held by namespace and name, as the API server keys them. False
// for a change that names no object, so cannot be applied to the snapshot.
const apply = <A>(
  objects: Map<string | symbol, Held<A>>,
  { ref, type, value }: Change<A>
): boolean => {
  const key =
    ref.name === undefined ? undefined : `${ref.namespace ?? ""}/${ref.name}`;
  if (type === "ADDED") {
    objects.set(key ?? Symbol("unnamed"), { uid: ref.uid, value });
    return true;
  }
  if (key === undefined) {
    return false;
  }
  if (type === "MODIFIED") {
    objects.set(key, { uid: ref.uid, value });
    return true;
  }
  // A delete that does not prove which object went leaves it standing.
  const held = objects.get(key);
  if (held?.uid === undefined || held.uid === ref.uid) {
    objects.delete(key);
  }
  return true;
};

// The snapshot as of the end marker. The wait is bounded between events, not
// overall: a large collection takes as long as it takes while it progresses.
// A server that never sends the marker, such as one that ignores WatchList,
// publishes nothing.
export const initialSnapshot = <A>(
  items: Queue.Dequeue<WatchItem<A>, KubernetesError | Cause.Done>,
  path: string,
  idle: Duration.Input
): Effect.Effect<ResourceEvent<A>, KubernetesError> => {
  const unfinished = (how: string) =>
    Effect.fail(
      kubernetesError(
        "watch",
        `the watch stream for ${path} ${how} before its initial events ended`
      )
    );
  const next = Queue.take(items).pipe(
    Effect.catchIf(Cause.isDone, () => unfinished("closed")),
    Effect.timeoutOption(idle),
    Effect.flatMap((result) =>
      result._tag === "None"
        ? unfinished("stalled")
        : Effect.succeed(result.value)
    )
  );
  return Effect.gen(function* () {
    const objects = new Map<string | symbol, Held<A>>();
    let item = yield* next;
    while (item.type !== "INITIAL_END") {
      if (!apply(objects, item)) {
        return yield* unfinished("sent a change that names no object");
      }
      item = yield* next;
    }
    return {
      type: "SYNC",
      values: Array.from(objects.values(), (held) => held.value),
    };
  });
};
