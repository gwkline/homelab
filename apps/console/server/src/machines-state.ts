import type { Machine } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import type { NodeEvent, PodEvent } from "@homelab/k8s/errors";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import { Context, Effect, Layer, PubSub, Ref, Stream } from "effect";

// The fold rebuilds its state on every event, so identity says exactly
// whether anything moved.
const emitIfChanged = <A>(before: A, after: A): boolean => before !== after;

// A subscription's first element is the current snapshot, so a client
// that arrives between two events still starts whole.
const snapshotThen = <A>(
  ref: Ref.Ref<A>,
  changes: PubSub.PubSub<A>
): Stream.Stream<A> =>
  Stream.unwrap(
    Effect.map(PubSub.subscribe(changes), (subscription) =>
      Stream.unwrap(
        Effect.map(Ref.get(ref), (current) =>
          Stream.concat(
            Stream.succeed(current),
            Stream.fromSubscription(subscription)
          )
        )
      )
    )
  );

// The one server-side fold of Kubernetes state: each resource's watch is
// opened once, folded into whole-collection state, and broadcast to every
// subscriber. The RPC layer pushes that state as stream elements, so one
// Kubernetes connection serves any number of clients.

// Whole-collection state after each event: SYNC replaces everything, an
// event upserts or removes one row. Unchanged row objects keep their
// identity, so downstream diffing only touches what moved.
export const foldMachines = (
  state: ReadonlyMap<string, Machine>,
  event: NodeEvent
): ReadonlyMap<string, Machine> => {
  if (event.type === "SYNC") {
    return new Map(event.values.map((machine) => [machine.name, machine]));
  }
  if (event.type === "DELETED") {
    return new Map([...state].filter(([name]) => name !== event.value.name));
  }
  // ADDED and MODIFIED share the upsert.
  return new Map(state).set(event.value.name, event.value);
};

export const foldPods = (
  state: ReadonlyMap<string, ReadonlyMap<string, PodSummary>>,
  event: PodEvent
): ReadonlyMap<string, ReadonlyMap<string, PodSummary>> => {
  if (event.type === "SYNC") {
    // Group the snapshot by node, accumulating every pod per machine —
    // one bucket per pod would drop all but the last on each machine.
    const buckets = new Map<string, Map<string, PodSummary>>();
    for (const entry of event.values) {
      const key = entry.nodeName ?? "";
      const bucket = buckets.get(key) ?? new Map<string, PodSummary>();
      bucket.set(entry.name, entry);
      buckets.set(key, bucket);
    }
    return buckets;
  }
  const key = event.value.nodeName ?? "";
  if (event.type === "DELETED") {
    const bucket = new Map(
      [...(state.get(key) ?? [])].filter(([name]) => name !== event.value.name)
    );
    return new Map(state).set(key, bucket);
  }
  // ADDED and MODIFIED share the upsert.
  const bucket = new Map([
    ...(state.get(key) ?? []),
    [event.value.name, event.value] as const,
  ]);
  return new Map(state).set(key, bucket);
};

export const podsOnMachine = (
  state: ReadonlyMap<string, ReadonlyMap<string, PodSummary>>,
  machine: string
): readonly PodSummary[] => {
  const bucket = state.get(machine);
  return bucket === undefined ? [] : [...bucket.values()];
};

interface MachinesStateShape {
  readonly machines: Effect.Effect<readonly Machine[]>;
  readonly machineChanges: Stream.Stream<readonly Machine[]>;
  readonly podsOnMachine: (
    machine: string
  ) => Effect.Effect<readonly PodSummary[]>;
  readonly podChanges: (
    machine: string
  ) => Stream.Stream<readonly PodSummary[]>;
}

export class MachinesState extends Context.Service<
  MachinesState,
  MachinesStateShape
>()("homelab/MachinesState") {
  static readonly layer = Layer.effect(
    MachinesState,
    Effect.gen(function* () {
      const kubernetes = yield* Kubernetes;
      const machinesRef = yield* Ref.make<readonly Machine[]>([]);
      const podsRef = yield* Ref.make<
        ReadonlyMap<string, ReadonlyMap<string, PodSummary>>
      >(new Map());
      // Bounded: a slow client must not hold the fold's progress hostage;
      // dropped elements for that client are acceptable, because its next
      // element is the whole collection again.
      const machineEvents = yield* PubSub.bounded<readonly Machine[]>(64);
      const podEvents =
        yield* PubSub.bounded<
          ReadonlyMap<string, ReadonlyMap<string, PodSummary>>
        >(64);

      const drainNodes = kubernetes.watchNodes.pipe(
        Stream.mapAccum(
          (): ReadonlyMap<string, Machine> => new Map(),
          (state, event: NodeEvent) => {
            const next = foldMachines(state, event);
            return [next, [next]] as const;
          }
        ),
        Stream.mapEffect((state) => {
          const machines = [...state.values()];
          return Effect.flatMap(
            Ref.modify(machinesRef, (previous) => {
              const changed = emitIfChanged(previous, machines);
              return [changed, changed ? machines : previous] as const;
            }),
            (changed) =>
              changed ? PubSub.publish(machineEvents, machines) : Effect.void
          );
        }),
        Stream.runDrain,
        Effect.forkScoped
      );
      yield* drainNodes;

      const drainPods = kubernetes.watchPods.pipe(
        Stream.mapAccum(
          (): ReadonlyMap<string, ReadonlyMap<string, PodSummary>> => new Map(),
          (state, event: PodEvent) => {
            const next = foldPods(state, event);
            return [next, [next]] as const;
          }
        ),
        Stream.mapEffect((state) =>
          Effect.flatMap(
            Ref.modify(podsRef, (previous) => {
              const changed = emitIfChanged(previous, state);
              return [changed, changed ? state : previous] as const;
            }),
            (changed) =>
              changed ? PubSub.publish(podEvents, state) : Effect.void
          )
        ),
        Stream.runDrain,
        Effect.forkScoped
      );
      yield* drainPods;

      return MachinesState.of({
        machineChanges: snapshotThen(machinesRef, machineEvents),
        machines: Ref.get(machinesRef),
        podChanges: (machine) =>
          snapshotThen(podsRef, podEvents).pipe(
            Stream.map((state) => podsOnMachine(state, machine))
          ),
        podsOnMachine: (machine) =>
          Effect.map(Ref.get(podsRef), (state) =>
            podsOnMachine(state, machine)
          ),
      });
    })
  );
}
