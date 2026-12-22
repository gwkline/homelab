import { WorkloadsWatch } from "@homelab/api/workloads";
import type {
  DeploymentInventory,
  ReplicaSetInventory,
  WorkloadsWatch as WorkloadsWatchType,
} from "@homelab/api/workloads";
import type { Deployment } from "@homelab/domain/deployment";
import type { Pod } from "@homelab/domain/pod";
import { podSummaryOf } from "@homelab/domain/pod";
import type { ReplicaSet } from "@homelab/domain/replicaset";
import type { StatefulSet } from "@homelab/domain/statefulset";
import type { ResourceEvent } from "@homelab/k8s/errors";
import { isPermanent } from "@homelab/k8s/errors";
import { deploymentSpec } from "@homelab/k8s/kinds/deployment";
import { replicaSetSpec } from "@homelab/k8s/kinds/replicaset";
import { statefulSetSpec } from "@homelab/k8s/kinds/statefulset";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { KindSpec } from "@homelab/k8s/registry";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  PubSub,
  Stream,
  SynchronizedRef,
} from "effect";

type Source = "deployments" | "replicaSets" | "pods" | "statefulSets";
type Status = WorkloadsWatchType["status"];
interface State {
  readonly deployments: ReadonlyMap<string, Deployment>;
  readonly replicaSets: ReadonlyMap<string, ReplicaSet>;
  readonly pods: ReadonlyMap<string, Pod>;
  readonly statefulSets: ReadonlyMap<string, StatefulSet>;
  readonly statuses: Readonly<Record<Source, Status>>;
  readonly lastUpdatedAt: string | null;
  readonly since: string | null;
}
const key = (row: { namespace: string; name: string }) =>
  `${row.namespace}/${row.name}`;
const combined = (statuses: Readonly<Record<Source, Status>>): Status => {
  const values = new Set([
    statuses.deployments,
    statuses.replicaSets,
    statuses.pods,
  ]);
  if (values.has("permission-denied")) {
    return "permission-denied";
  }
  if (values.has("reconnecting")) {
    return "reconnecting";
  }
  return "live";
};
const initial: State = {
  deployments: new Map(),
  lastUpdatedAt: null,
  pods: new Map(),
  replicaSets: new Map(),
  since: null,
  statefulSets: new Map(),
  statuses: {
    deployments: "reconnecting",
    pods: "reconnecting",
    replicaSets: "reconnecting",
    statefulSets: "reconnecting",
  },
};
export const foldWorkloadResources = <
  A extends { namespace: string; name: string; uid?: string | null },
>(
  map: ReadonlyMap<string, A>,
  event: ResourceEvent<A>
) => {
  if (event.type === "SYNC") {
    return new Map(event.values.map((row) => [key(row), row]));
  }
  const next = new Map(map);
  if (event.type === "DELETED") {
    const current = map.get(key(event.value));
    if (
      current?.uid !== null &&
      current?.uid !== undefined &&
      event.value.uid !== null &&
      event.value.uid !== undefined &&
      current.uid !== event.value.uid
    ) {
      return map;
    }
    next.delete(key(event.value));
  } else {
    next.set(key(event.value), event.value);
  }
  return next;
};

const deploymentInventoryOf = (
  deployment: Deployment
): DeploymentInventory => ({
  ...(deployment.availableReplicas === undefined
    ? {}
    : { availableReplicas: deployment.availableReplicas }),
  conditions: deployment.conditions.map((condition) => ({
    ...(condition.reason === undefined ? {} : { reason: condition.reason }),
    status: condition.status,
    type: condition.type,
  })),
  created: deployment.created,
  desiredReplicas: deployment.desiredReplicas,
  generation: deployment.generation,
  name: deployment.name,
  namespace: deployment.namespace,
  ...(deployment.paused === undefined ? {} : { paused: deployment.paused }),
  ...(deployment.observedGeneration === undefined
    ? {}
    : { observedGeneration: deployment.observedGeneration }),
  ...(deployment.readyReplicas === undefined
    ? {}
    : { readyReplicas: deployment.readyReplicas }),
  ...(deployment.selector === undefined
    ? {}
    : { selector: deployment.selector }),
  strategy: deployment.strategy,
  ...(deployment.uid === undefined ? {} : { uid: deployment.uid }),
  ...(deployment.unavailableReplicas === undefined
    ? {}
    : { unavailableReplicas: deployment.unavailableReplicas }),
  ...(deployment.updatedReplicas === undefined
    ? {}
    : { updatedReplicas: deployment.updatedReplicas }),
});

const replicaSetInventoryOf = (
  replicaSet: ReplicaSet
): ReplicaSetInventory => ({
  ...(replicaSet.availableReplicas === undefined
    ? {}
    : { availableReplicas: replicaSet.availableReplicas }),
  conditions: replicaSet.conditions,
  created: replicaSet.created,
  desiredReplicas: replicaSet.desiredReplicas,
  ...(replicaSet.fullyLabeledReplicas === undefined
    ? {}
    : { fullyLabeledReplicas: replicaSet.fullyLabeledReplicas }),
  name: replicaSet.name,
  namespace: replicaSet.namespace,
  owner: replicaSet.owner,
  ...(replicaSet.ownerKind === undefined
    ? {}
    : { ownerKind: replicaSet.ownerKind }),
  ...(replicaSet.ownerUid === undefined
    ? {}
    : { ownerUid: replicaSet.ownerUid }),
  ...(replicaSet.readyReplicas === undefined
    ? {}
    : { readyReplicas: replicaSet.readyReplicas }),
  selector: replicaSet.selector,
  ...(replicaSet.uid === undefined ? {} : { uid: replicaSet.uid }),
});

export class WorkloadsState extends Context.Service<
  WorkloadsState,
  { readonly changes: Stream.Stream<WorkloadsWatchType> }
>()("homelab/WorkloadsState") {
  static readonly layer = Layer.effect(
    WorkloadsState,
    Effect.gen(function* () {
      const kubernetes = yield* Kubernetes;
      const state = yield* SynchronizedRef.make(initial);
      const bus = yield* PubSub.sliding<WorkloadsWatchType>({
        capacity: 1,
        replay: 1,
      });
      const snapshot = (value: State): WorkloadsWatchType => {
        const status = combined(value.statuses);
        return WorkloadsWatch.make({
          deploymentStatus: value.statuses.deployments,
          deployments: [...value.deployments.values()].map(
            deploymentInventoryOf
          ),
          lastUpdatedAt: value.lastUpdatedAt,
          pods: [...value.pods.values()].map(podSummaryOf),
          podsStatus: value.statuses.pods,
          replicaSets: [...value.replicaSets.values()].map(
            replicaSetInventoryOf
          ),
          replicaSetsStatus: value.statuses.replicaSets,
          since: value.since,
          ...(value.statuses.statefulSets === "live"
            ? {
                statefulSets: [...value.statefulSets.values()].map((row) => ({
                  created: row.created,
                  desiredReplicas: row.replicas,
                  name: row.name,
                  namespace: row.namespace,
                  readyReplicas: row.readyReplicas,
                  ...(row.uid === undefined ? {} : { uid: row.uid }),
                  updateStrategy: row.updateStrategy,
                })),
              }
            : {}),
          status,
        });
      };
      yield* PubSub.publish(bus, snapshot(initial));
      const update = (
        source: Source,
        status: Status,
        apply?: (current: State) => State
      ) =>
        SynchronizedRef.updateEffect(state, (current) =>
          Effect.gen(function* () {
            const statuses = { ...current.statuses, [source]: status };
            const overall = combined(statuses);
            const was = combined(current.statuses);
            const now = DateTime.formatIso(yield* DateTime.now);
            const next = {
              ...(apply?.(current) ?? current),
              lastUpdatedAt: apply ? now : current.lastUpdatedAt,
              since: overall === was ? (current.since ?? now) : now,
              statuses,
            };
            yield* PubSub.publish(bus, snapshot(next));
            return next;
          })
        );
      const watchKind = <A extends { name: string; namespace: string }>(
        source: "deployments" | "replicaSets" | "statefulSets",
        spec: KindSpec<A>,
        apply: (current: State, event: ResourceEvent<A>) => State
      ) =>
        kubernetes
          .watchKind(spec, {
            onStatus: (s) =>
              s._tag === "live"
                ? Effect.void
                : update(
                    source,
                    s._tag === "permanent"
                      ? "permission-denied"
                      : "reconnecting"
                  ),
          })
          .pipe(
            Stream.runForEach((event) =>
              update(source, "live", (current) => apply(current, event))
            ),
            Effect.catchTag("KubernetesError", (error) =>
              update(
                source,
                isPermanent(error) ? "permission-denied" : "reconnecting"
              )
            ),
            Effect.forkScoped
          );
      yield* watchKind("deployments", deploymentSpec, (current, event) => ({
        ...current,
        deployments: foldWorkloadResources(current.deployments, event),
      }));
      yield* watchKind("replicaSets", replicaSetSpec, (current, event) => ({
        ...current,
        replicaSets: foldWorkloadResources(current.replicaSets, event),
      }));
      yield* watchKind("statefulSets", statefulSetSpec, (current, event) => ({
        ...current,
        statefulSets: foldWorkloadResources(current.statefulSets, event),
      }));
      yield* kubernetes
        .watchPods({
          onStatus: (status) =>
            status._tag === "live"
              ? Effect.void
              : update(
                  "pods",
                  status._tag === "permanent"
                    ? "permission-denied"
                    : "reconnecting"
                ),
        })
        .pipe(
          Stream.runForEach((event) =>
            update("pods", "live", (current) => ({
              ...current,
              pods: foldWorkloadResources(current.pods, event),
            }))
          ),
          Effect.catchTag("KubernetesError", (error) =>
            update(
              "pods",
              isPermanent(error) ? "permission-denied" : "reconnecting"
            )
          ),
          Effect.forkScoped
        );
      return WorkloadsState.of({ changes: Stream.fromPubSub(bus) });
    })
  );
}
