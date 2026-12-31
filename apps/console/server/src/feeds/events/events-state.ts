import type { EventsWatch, TimelineEvent } from "@homelab/api/events";
import type { WatchStatus } from "@homelab/api/live";
import type { Event } from "@homelab/domain/event";
import { isPermanent, statusAfter } from "@homelab/k8s/errors";
import type { ResourceEvent } from "@homelab/k8s/errors";
import { eventSpec } from "@homelab/k8s/kinds/event";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  PubSub,
  Stream,
  SynchronizedRef,
} from "effect";

interface State {
  readonly events: ReadonlyMap<string, Event>;
  readonly lastUpdatedAt: string | null;
  readonly since: string | null;
  readonly status: WatchStatus;
}
const MAX_EVENTS = 1000;
const initial: State = {
  events: new Map(),
  lastUpdatedAt: null,
  since: null,
  status: "reconnecting",
};
const keyOf = (event: Event) => `${event.namespace}/${event.name}`;
export const foldEvents = (
  current: ReadonlyMap<string, Event>,
  change: ResourceEvent<Event>
): ReadonlyMap<string, Event> => {
  if (change.type === "SYNC") {
    return boundedEvents(
      new Map(change.values.map((event) => [keyOf(event), event]))
    );
  }
  const next = new Map(current);
  const key = keyOf(change.value);
  if (change.type === "DELETED") {
    next.delete(key);
  } else {
    // MODIFIED carries Kubernetes' cumulative count; never add it again.
    next.set(key, change.value);
  }
  return boundedEvents(next);
};
const time = (value: string | null, fallback: string | null): string | null => {
  const parsed = value === null ? Option.none() : DateTime.make(value);
  if (Option.isNone(parsed)) {
    return fallback;
  }
  return DateTime.formatIso(parsed.value);
};
const epochOf = (value: string | null): number => {
  if (value === null) {
    return 0;
  }
  const parsed = DateTime.make(value);
  return Option.isSome(parsed) ? DateTime.toEpochMillis(parsed.value) : 0;
};
const boundedEvents = (events: ReadonlyMap<string, Event>) =>
  new Map(
    [...events.entries()]
      .toSorted(
        ([, left], [, right]) =>
          epochOf(right.lastSeen ?? right.firstSeen ?? right.created) -
          epochOf(left.lastSeen ?? left.firstSeen ?? left.created)
      )
      .slice(0, MAX_EVENTS)
  );
export const projectEvent = (event: Event): TimelineEvent => ({
  count: event.count ?? null,
  firstObservedAt: time(
    event.firstSeen,
    time(event.lastSeen, time(event.created, null))
  ),
  involvedKind: event.involvedObject.kind,
  involvedName: event.involvedObject.name,
  involvedNamespace: event.involvedObject.namespace,
  involvedUid: event.involvedObject.uid ?? null,
  lastObservedAt: time(
    event.lastSeen,
    time(event.firstSeen, time(event.created, null))
  ),
  namespace: event.namespace,
  reason: event.reason.slice(0, 120),
  type: event.type,
  uid: keyOf(event),
});
const watch = (state: State): EventsWatch => ({
  events: [...state.events.values()]
    .map(projectEvent)
    .toSorted((a, b) => epochOf(b.lastObservedAt) - epochOf(a.lastObservedAt)),
  lastUpdatedAt: state.lastUpdatedAt,
  since: state.since,
  status: state.status,
});

export class EventsState extends Context.Service<
  EventsState,
  { readonly eventsChanges: Stream.Stream<EventsWatch> }
>()("homelab/EventsState") {
  static readonly layer = Layer.effect(
    EventsState,
    Effect.gen(function* () {
      const kubernetes = yield* Kubernetes;
      const state = yield* SynchronizedRef.make(initial);
      const bus = yield* PubSub.sliding<EventsWatch>({
        capacity: 1,
        replay: 1,
      });
      yield* PubSub.publish(bus, watch(initial));
      const update = (
        reported: WatchStatus | undefined,
        change?: ResourceEvent<Event>
      ) =>
        SynchronizedRef.updateEffect(state, (current) =>
          Effect.gen(function* () {
            const status = change
              ? statusAfter(change, current.status)
              : (reported ?? current.status);
            if (
              change === undefined &&
              current.status === status &&
              current.since !== null
            ) {
              return current;
            }
            const now = DateTime.formatIso(yield* DateTime.now);
            const next: State = {
              events:
                change === undefined
                  ? current.events
                  : foldEvents(current.events, change),
              lastUpdatedAt: change === undefined ? current.lastUpdatedAt : now,
              since: status === current.status ? (current.since ?? now) : now,
              status,
            };
            yield* PubSub.publish(bus, watch(next));
            return next;
          })
        );
      yield* kubernetes
        .watchKind(eventSpec, {
          onStatus: (status) =>
            status._tag === "live"
              ? Effect.void
              : update(
                  status._tag === "permanent"
                    ? "permission-denied"
                    : "reconnecting"
                ),
        })
        .pipe(
          Stream.runForEach((change) => update(undefined, change)),
          Effect.catchTag("KubernetesError", (error) =>
            update(isPermanent(error) ? "permission-denied" : "reconnecting")
          ),
          Effect.forkScoped
        );
      return EventsState.of({ eventsChanges: Stream.fromPubSub(bus) });
    })
  );
}
