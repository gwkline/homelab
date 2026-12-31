// A WatchList's initial events, folded into one snapshot: whatever changed
// while it was being sent is already evidence, so the first reading has it.
// Anything that cannot be read or told apart fails the attempt: a snapshot
// that guessed could drop a failure and give an all-clear.
import { Cause, Clock, Effect, Equal, Queue } from "effect";

import { kubernetesError } from "./errors.ts";
import type { KubernetesError, ResourceEvent } from "./errors.ts";
import type { Change, WatchItem } from "./watch-event.ts";

// Without progress, and in all: a large collection takes as long as it takes
// while it grows, but one that only churns does not wait for ever.
const IDLE_MS = 10_000;
const LIMIT_MS = 60_000;

interface Held<A> {
  readonly uid: string | undefined;
  readonly value: A;
}

interface Snapshot<A> {
  readonly objects: Map<string, Held<A>>;
  readonly owners: Map<string, string>;
}

// Objects are keyed by namespace and name, as the API server keys them. A
// nameless one can only be added, and only if its uid tells it apart.
const keyOf = <A>({ ref, type }: Change<A>): string | undefined => {
  if (ref.name) {
    return `name:${ref.namespace ?? ""}/${ref.name}`;
  }
  return type === "ADDED" && ref.uid ? `uid:${ref.uid}` : undefined;
};

type Outcome = "progress" | "repeat" | "unidentified" | "conflict";

// A name keeps one uid and a uid one name until a delete releases both.
const apply = <A>(
  { objects, owners }: Snapshot<A>,
  change: Change<A>
): Outcome => {
  const key = keyOf(change);
  if (key === undefined) {
    return "unidentified";
  }
  const uid = change.ref.uid || undefined;
  const held = objects.get(key);
  const owner = uid === undefined ? undefined : owners.get(uid);
  if (
    (held !== undefined && held.uid !== uid) ||
    (owner !== undefined && owner !== key)
  ) {
    return "conflict";
  }
  if (change.type === "DELETED") {
    if (uid !== undefined) {
      owners.delete(uid);
    }
    return objects.delete(key) ? "progress" : "repeat";
  }
  if (held !== undefined && Equal.equals(held.value, change.value)) {
    return "repeat";
  }
  objects.set(key, { uid, value: change.value });
  if (uid !== undefined) {
    owners.set(uid, key);
  }
  return "progress";
};

const REFUSALS = {
  conflict: "sent two identities for one object",
  undecodable: "sent an object that does not decode",
  unidentified: "sent a change that names no object",
} as const;

// The snapshot as of the end marker. A server that never sends the marker,
// such as one that ignores WatchList, publishes nothing.
export const initialSnapshot = <A>(
  items: Queue.Dequeue<WatchItem<A>, KubernetesError | Cause.Done>,
  path: string
): Effect.Effect<ResourceEvent<A>, KubernetesError> => {
  const unfinished = (how: string) =>
    Effect.fail(
      kubernetesError(
        "watch",
        `the watch stream for ${path} ${how} before its initial events ended`
      )
    );
  const nextBefore = (deadline: number) =>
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
    const snapshot: Snapshot<A> = { objects: new Map(), owners: new Map() };
    const started = yield* Clock.currentTimeMillis;
    let progressed = started;
    const take = () =>
      nextBefore(Math.min(progressed + IDLE_MS, started + LIMIT_MS));
    let item = yield* take();
    while (item.type !== "INITIAL_END") {
      const outcome =
        item.type === "UNDECODABLE" ? "undecodable" : apply(snapshot, item);
      if (outcome === "progress") {
        progressed = yield* Clock.currentTimeMillis;
      } else if (outcome !== "repeat") {
        return yield* unfinished(REFUSALS[outcome]);
      }
      item = yield* take();
    }
    return {
      type: "SYNC",
      values: Array.from(snapshot.objects.values(), (held) => held.value),
    };
  });
};
