import { MachinesWatch, PodsWatch } from "@homelab/api/machines";
import type {
  MachineUsage,
  MachineUsageIssue,
  TrendSample,
} from "@homelab/api/machines";
import type { Machine } from "@homelab/domain/machine";
import type { Pod } from "@homelab/domain/pod";
import { podSummaryOf } from "@homelab/domain/pod";
import { kubernetesError } from "@homelab/k8s/errors";
import type { NodeEvent, PodEvent } from "@homelab/k8s/errors";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { ReconnectStatus } from "@homelab/k8s/reconnect";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Context, Effect, Layer, PubSub, Ref, Stream } from "effect";

import { nowIso } from "./dev-clock.ts";
import type { MachineFeed, PodFeed } from "./machines-feeds.ts";
import {
  allPodFeedToWatch,
  dedupePodEnvelopes,
  machineFeedToWatch,
  statusFor,
  confirmStatus,
} from "./machines-feeds.ts";
import { foldMachines, foldPods, podsOnMachine } from "./machines-folds.ts";
import { podDetailChangesOf, readPodDetailOf } from "./machines-pod-detail.ts";
import type { MachinesStateShape } from "./machines-state-contract.ts";
import { forkTrendPoll } from "./machines-trends.ts";
import { collectUsageOnce, usageSchedule } from "./machines-usage.ts";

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
      const podsRef = yield* Ref.make<ReadonlyMap<string, Pod>>(new Map());
      const nodeStatusRef = yield* Ref.make<
        Pick<MachineFeed, "since" | "status">
      >({ since: null, status: "reconnecting" });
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
      const trendInitializedRef = yield* Ref.make(false);

      // Slow subscribers keep only the latest whole state and converge on reconnect.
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

      const onStatus =
        (ref: typeof nodeStatusRef, publish: Effect.Effect<void>) =>
        (update: ReconnectStatus) =>
          Effect.gen(function* () {
            yield* Ref.set(ref, statusFor(update, yield* nowIso));
            yield* publish;
          });
      const onNodeStatus = onStatus(nodeStatusRef, publishMachines);
      const onPodStatus = onStatus(podStatusRef, publishPods);

      const drainNodes = kubernetes.watchNodes({ onStatus: onNodeStatus }).pipe(
        Stream.mapAccum(
          (): ReadonlyMap<string, Machine> => new Map(),
          (state, event: NodeEvent) => {
            const next = foldMachines(state, event);
            return [next, [[next, event] as const] as const] as const;
          }
        ),
        Stream.mapEffect(([state, event]) =>
          Effect.gen(function* () {
            yield* confirmStatus(nodeStatusRef, event, yield* nowIso);
            yield* Ref.set(machinesRef, state);
            yield* Ref.set(nodeUpdateRef, yield* nowIso);
            yield* publishMachines;
          })
        ),
        // Permanent failures were reported through the status hook; keep the last envelope.
        Stream.catchTag("KubernetesError", () => Stream.empty),
        Stream.runDrain,
        Effect.forkScoped
      );
      yield* drainNodes;

      const drainPods = kubernetes.watchPods({ onStatus: onPodStatus }).pipe(
        Stream.mapAccum(
          (): ReadonlyMap<string, Pod> => new Map(),
          (state, event: PodEvent) => {
            const next = foldPods(state, event);
            return [next, [[next, event] as const] as const] as const;
          }
        ),
        Stream.mapEffect(([state, event]) =>
          Effect.gen(function* () {
            yield* confirmStatus(podStatusRef, event, yield* nowIso);
            yield* Ref.set(podsRef, state);
            yield* Ref.set(podUpdateRef, yield* nowIso);
            yield* publishPods;
          })
        ),
        Stream.catchTag("KubernetesError", () => Stream.empty),
        Stream.runDrain,
        Effect.forkScoped
      );
      yield* drainPods;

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

      // Trend polling follows the source scrape cadence and retains a bounded window.
      yield* forkTrendPoll(
        vm,
        { initializedRef: trendInitializedRef, machinesRef, trendRef },
        publishMachines
      );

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

      const readPods = (machine: string | null): Effect.Effect<PodsWatch> =>
        Effect.map(
          Effect.all([
            Ref.get(podsRef),
            Ref.get(podStatusRef),
            Ref.get(podUpdateRef),
          ]),
          ([pods, podStatus, lastUpdatedAt]) =>
            PodsWatch.make({
              lastUpdatedAt,
              pods:
                machine === null
                  ? [...pods.values()].map(podSummaryOf)
                  : podsOnMachine(pods, machine),
              since: podStatus.since,
              status: podStatus.status,
            })
        );

      const readPodDetail = readPodDetailOf(
        podsRef,
        podStatusRef,
        podUpdateRef
      );

      return MachinesState.of({
        allPodChanges: Stream.unwrap(
          Effect.map(PubSub.subscribe(podFeeds), (subscription) =>
            Stream.concat(
              Stream.unwrap(Effect.map(readPods(null), Stream.succeed)),
              Stream.fromSubscription(subscription).pipe(
                Stream.map(allPodFeedToWatch)
              )
            )
          )
        ),
        machineChanges: Stream.unwrap(
          Effect.map(PubSub.subscribe(machineFeeds), (subscription) =>
            Stream.unwrap(
              Effect.map(readMachines(), (current) =>
                Stream.concat(
                  Stream.succeed(current),
                  // Map the shared feed to the public contract envelope.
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
        podDetailChanges: podDetailChangesOf(podFeeds, readPodDetail),
        ...(kubernetes.podLogs === undefined
          ? {}
          : {
              podLogs: (input: unknown) =>
                kubernetes.podLogs?.(input) ??
                Stream.fail(
                  kubernetesError("watch", "pod log source is unavailable")
                ),
            }),
        podsOnMachine: (machine: string) =>
          Effect.map(Ref.get(podsRef), (pods) => podsOnMachine(pods, machine)),
      });
    })
  );
}
