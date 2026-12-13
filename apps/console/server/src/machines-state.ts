// The one server-side fold of Kubernetes state and metrics: each
// resource's watch is opened once, folded into whole-collection state
// (the pure folds live in machines-folds.ts), and broadcast as status
// envelopes — the collection, why the data is the way it is (live,
// reconnecting, permission-denied) and how old it is. The RPC layer
// pushes those envelopes as stream elements, so one Kubernetes
// connection serves any number of clients.
import { MachinesWatch, PodsWatch } from "@homelab/api/machines";
import type {
  MachineUsage,
  MachineUsageIssue,
  TrendSample,
} from "@homelab/api/machines";
import type { Machine } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import type { NodeEvent, PodEvent } from "@homelab/k8s/errors";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { ReconnectStatus } from "@homelab/k8s/reconnect";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Context, Effect, Layer, PubSub, Ref, Stream } from "effect";

import { nowIso } from "./dev-clock.ts";
import type { MachineFeed, PodFeed } from "./machines-feeds.ts";
import {
  dedupePodEnvelopes,
  machineFeedToWatch,
  statusFor,
} from "./machines-feeds.ts";
import { foldMachines, foldPods, podsOnMachine } from "./machines-folds.ts";
import {
  collectUsageOnce,
  forkTrendPoll,
  usageSchedule,
} from "./machines-usage.ts";

interface MachinesStateShape {
  readonly machines: Effect.Effect<MachinesWatch>;
  readonly machineChanges: Stream.Stream<MachinesWatch>;
  readonly podsOnMachine: (
    machine: string
  ) => Effect.Effect<readonly PodSummary[]>;
  readonly podChanges: (machine: string) => Stream.Stream<PodsWatch>;
}

export class MachinesState extends Context.Service<
  MachinesState,
  MachinesStateShape
>()("homelab/MachinesState") {
  static readonly layer = Layer.effect(
    MachinesState,
    Effect.gen(function* () {
      const kubernetes = yield* Kubernetes;
      const vm = yield* VictoriaMetrics;

      const machinesRef = yield* Ref.make<ReadonlyMap<string, Machine>>(
        new Map()
      );
      const podsRef = yield* Ref.make<ReadonlyMap<string, PodSummary>>(
        new Map()
      );
      const nodeStatusRef = yield* Ref.make<{
        readonly since: string | null;
        readonly status: MachinesWatch["status"];
      }>({ since: null, status: "live" });
      const podStatusRef = yield* Ref.make<{
        readonly since: string | null;
        readonly status: MachinesWatch["status"];
      }>({ since: null, status: "live" });
      const nodeUpdateRef = yield* Ref.make<string | null>(null);
      const podUpdateRef = yield* Ref.make<string | null>(null);
      const usageRef = yield* Ref.make<readonly MachineUsage[]>([]);
      const usageIssuesRef = yield* Ref.make<readonly MachineUsageIssue[]>([]);
      const usageUnavailableRef = yield* Ref.make<boolean>(false);
      const usageUpdateRef = yield* Ref.make<string | null>(null);
      const trendRef = yield* Ref.make<{
        readonly cpu: readonly TrendSample[];
        readonly memory: readonly TrendSample[];
        readonly cpuStale: boolean;
        readonly memoryStale: boolean;
      }>({ cpu: [], cpuStale: false, memory: [], memoryStale: false });

      // Keep only the newest whole-state envelope. A slow subscriber
      // can skip intermediate states and still converge without waiting
      // for another source event; publishing never waits for consumers.
      const machineFeeds = yield* PubSub.sliding<MachineFeed>(1);
      const podFeeds = yield* PubSub.sliding<PodFeed>(1);

      const publishMachines = Effect.gen(function* () {
        const machines = yield* Ref.get(machinesRef);
        const nodeStatus = yield* Ref.get(nodeStatusRef);
        const lastUpdatedAt = yield* Ref.get(nodeUpdateRef);
        const usage = yield* Ref.get(usageRef);
        const usageIssues = yield* Ref.get(usageIssuesRef);
        const usageLastUpdatedAt = yield* Ref.get(usageUpdateRef);
        const usageUnavailable = yield* Ref.get(usageUnavailableRef);
        const usageTrend = yield* Ref.get(trendRef);
        yield* PubSub.publish(machineFeeds, {
          lastUpdatedAt,
          machines,
          since: nodeStatus.since,
          status: nodeStatus.status,
          usage,
          usageIssues,
          usageLastUpdatedAt,
          usageTrend,
          usageUnavailable,
        });
      });

      const publishPods = Effect.gen(function* () {
        const pods = yield* Ref.get(podsRef);
        const podStatus = yield* Ref.get(podStatusRef);
        const lastUpdatedAt = yield* Ref.get(podUpdateRef);
        yield* PubSub.publish(podFeeds, {
          lastUpdatedAt,
          pods,
          since: podStatus.since,
          status: podStatus.status,
        });
      });

      const onNodeStatus = (update: ReconnectStatus): Effect.Effect<void> =>
        Effect.andThen(
          Ref.update(nodeStatusRef, () => statusFor(update)),
          publishMachines
        );

      const onPodStatus = (update: ReconnectStatus): Effect.Effect<void> =>
        Effect.andThen(
          Ref.update(podStatusRef, () => statusFor(update)),
          publishPods
        );

      const drainNodes = kubernetes.watchNodes({ onStatus: onNodeStatus }).pipe(
        Stream.mapAccum(
          (): ReadonlyMap<string, Machine> => new Map(),
          (state, event: NodeEvent) => {
            const next = foldMachines(state, event);
            return [next, [next] as const] as const;
          }
        ),
        Stream.mapEffect((state) =>
          Effect.andThen(
            Ref.set(machinesRef, state),
            Effect.andThen(Ref.set(nodeUpdateRef, nowIso()), publishMachines)
          )
        ),
        // A permanent failure was already reported through the status
        // hook; the drain ends so the fold stops pretending to watch,
        // and the last true envelope stays on screen.
        Stream.catchTag("KubernetesError", () => Stream.empty),
        Stream.runDrain,
        Effect.forkScoped
      );
      yield* drainNodes;

      const drainPods = kubernetes.watchPods({ onStatus: onPodStatus }).pipe(
        Stream.mapAccum(
          (): ReadonlyMap<string, PodSummary> => new Map(),
          (state, event: PodEvent) => {
            const next = foldPods(state, event);
            return [next, [next] as const] as const;
          }
        ),
        Stream.mapEffect((state) =>
          Effect.andThen(
            Ref.set(podsRef, state),
            Effect.andThen(Ref.set(podUpdateRef, nowIso()), publishPods)
          )
        ),
        Stream.catchTag("KubernetesError", () => Stream.empty),
        Stream.runDrain,
        Effect.forkScoped
      );
      yield* drainPods;

      // The usage poll runs once at boot and on its jittered schedule;
      // every pass publishes. A failed metrics poll keeps the last
      // successful values and marks them stale independently of the
      // Kubernetes watch freshness.
      const collectUsage = collectUsageOnce(
        (promql) => vm.queryInstantLabeled({ promql }),
        {
          machinesRef,
          usageIssuesRef,
          usageRef,
          usageUnavailableRef,
          usageUpdateRef,
        }
      ).pipe(
        Effect.catchTag("MetricsError", () =>
          Ref.set(usageUnavailableRef, true)
        ),
        Effect.andThen(publishMachines),
        Effect.repeat(usageSchedule),
        Effect.forkScoped
      );
      yield* collectUsage;

      // The trend poll: slower than usage, one range query per family,
      // scaled against the fold's own capacities — the wiring lives
      // with the collector it runs.
      yield* forkTrendPoll(vm, { machinesRef, trendRef }, publishMachines);

      const readMachines = (): Effect.Effect<MachinesWatch> =>
        Effect.map(
          Effect.all([
            Ref.get(machinesRef),
            Ref.get(nodeStatusRef),
            Ref.get(nodeUpdateRef),
            Ref.get(usageRef),
            Ref.get(usageIssuesRef),
            Ref.get(usageUpdateRef),
            Ref.get(trendRef),
            Ref.get(usageUnavailableRef),
          ]),
          ([
            machines,
            nodeStatus,
            lastUpdatedAt,
            usage,
            usageIssues,
            usageLastUpdatedAt,
            usageTrend,
            usageUnavailable,
          ]) =>
            MachinesWatch.make({
              lastUpdatedAt,
              machines: [...machines.values()],
              since: nodeStatus.since,
              status: nodeStatus.status,
              usage,
              usageIssues,
              usageLastUpdatedAt,
              usageTrend,
              usageUnavailable,
            })
        );

      // The whole-envelope read for one machine, used as the first
      // element so a subscriber never waits for the next event.
      const readPods = (machine: string): Effect.Effect<PodsWatch> =>
        Effect.map(
          Effect.all([
            Ref.get(podsRef),
            Ref.get(podStatusRef),
            Ref.get(podUpdateRef),
          ]),
          ([pods, podStatus, lastUpdatedAt]) =>
            PodsWatch.make({
              lastUpdatedAt,
              pods: podsOnMachine(pods, machine),
              since: podStatus.since,
              status: podStatus.status,
            })
        );

      return MachinesState.of({
        machineChanges: Stream.unwrap(
          Effect.map(PubSub.subscribe(machineFeeds), (subscription) =>
            Stream.unwrap(
              Effect.map(readMachines(), (current) =>
                Stream.concat(
                  Stream.succeed(current),
                  // The internal feed carries the fold's map; the
                  // contract element is the decoded envelope.
                  Stream.fromSubscription(subscription).pipe(
                    Stream.map(machineFeedToWatch)
                  )
                )
              )
            )
          )
        ),
        machines: readMachines(),
        podChanges: (machine: string) =>
          Stream.unwrap(
            Effect.map(PubSub.subscribe(podFeeds), (subscription) =>
              Stream.concat(
                Stream.unwrap(Effect.map(readPods(machine), Stream.succeed)),
                Stream.fromSubscription(subscription).pipe(
                  dedupePodEnvelopes(machine)
                )
              )
            )
          ),
        podsOnMachine: (machine: string) =>
          Effect.map(Ref.get(podsRef), (pods) => podsOnMachine(pods, machine)),
      });
    })
  );
}
