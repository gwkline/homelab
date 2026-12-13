import type {
  MachinesWatch,
  PodDetailWatch,
  PodsWatch,
} from "@homelab/api/machines";
import type { PodSummary } from "@homelab/domain/pod";
import type { Effect, Stream } from "effect";

export interface MachinesStateShape {
  readonly machines: Effect.Effect<MachinesWatch>;
  readonly machineChanges: Stream.Stream<MachinesWatch>;
  readonly podsOnMachine: (
    machine: string
  ) => Effect.Effect<readonly PodSummary[]>;
  readonly podChanges: (machine: string) => Stream.Stream<PodsWatch>;
  readonly allPodChanges: Stream.Stream<PodsWatch>;
  readonly podDetailChanges: (
    namespace: string,
    name: string
  ) => Stream.Stream<PodDetailWatch>;
}
