import type {
  DeploymentInventory,
  ReplicaSetInventory,
  StatefulSetInventory,
} from "@homelab/api/workloads";
import type { PodSummary } from "@homelab/domain/pod";

import { AppRoute } from "../registry/routes.ts";
import { serviceOf } from "../service-catalog.ts";
import { readinessOf } from "./readiness.ts";
import { encodeWorkloadsSearch } from "./workloads-search.ts";
import type { WorkloadsSearch } from "./workloads-search.ts";

export interface Group {
  namespace: string;
  kind: string;
  name: string;
  uid: string | null;
  pods: PodSummary[];
  deployment?: DeploymentInventory;
  replicaSets?: ReplicaSetInventory[];
  replicaSet?: ReplicaSetInventory;
  statefulSet?: StatefulSetInventory;
}
export const identity = (group: Group) =>
  `${group.namespace}\u0000${group.kind}\u0000${group.name}\u0000${group.uid ?? ""}`;
const deploymentKey = (namespace: string, name: string, uid: string) =>
  `${namespace}\u0000Deployment\u0000${name}\u0000${uid}`;

export const groupsOf = (pods: readonly PodSummary[]): Group[] => {
  const groups = new Map<string, Group>();
  for (const pod of pods) {
    const owner = pod.owners?.find((candidate) => candidate.controller);
    const group: Group = owner
      ? {
          kind: owner.kind,
          name: owner.name,
          namespace: pod.namespace,
          pods: [],
          uid: owner.uid ?? null,
        }
      : {
          kind: pod.owners?.length ? "Unknown owner" : "Standalone",
          name: pod.name,
          namespace: pod.namespace,
          pods: [],
          uid: pod.uid ?? null,
        };
    const key = identity(group);
    const existing = groups.get(key);
    (existing ?? (groups.set(key, group), group)).pods.push(pod);
  }
  return [...groups.values()];
};

const includeReplicaSets = (
  groups: Group[],
  replicaSets: readonly ReplicaSetInventory[]
) => {
  for (const replicaSet of replicaSets) {
    const group = groups.find(
      (candidate) =>
        candidate.namespace === replicaSet.namespace &&
        candidate.kind === "ReplicaSet" &&
        candidate.name === replicaSet.name &&
        candidate.uid === replicaSet.uid
    );
    if (group) {
      group.replicaSet = replicaSet;
    } else {
      groups.push({
        kind: "ReplicaSet",
        name: replicaSet.name,
        namespace: replicaSet.namespace,
        pods: [],
        replicaSet,
        uid: replicaSet.uid ?? null,
      });
    }
  }
};

const replicaSetsByDeployment = (
  deployments: readonly DeploymentInventory[],
  replicaSets: readonly ReplicaSetInventory[]
) => {
  const known = new Map(
    deployments.flatMap((deployment) =>
      deployment.uid
        ? [
            [
              deploymentKey(
                deployment.namespace,
                deployment.name,
                deployment.uid
              ),
              deployment,
            ] as const,
          ]
        : []
    )
  );
  const result = new Map<string, ReplicaSetInventory[]>();
  for (const replicaSet of replicaSets) {
    const { owner, ownerKind, ownerUid } = replicaSet;
    if (ownerKind !== "Deployment" || !ownerUid) {
      continue;
    }
    const deployment = known.get(
      deploymentKey(replicaSet.namespace, owner ?? "", ownerUid)
    );
    if (!deployment || deployment.name !== owner) {
      continue;
    }
    const key = deploymentKey(
      deployment.namespace,
      deployment.name,
      deployment.uid ?? ""
    );
    result.set(key, [...(result.get(key) ?? []), replicaSet]);
  }
  return result;
};

const deploymentGroup = (
  deployment: DeploymentInventory,
  replicaSets: readonly ReplicaSetInventory[],
  observedGroups: readonly Group[]
): Group => {
  const group: Group = {
    deployment,
    kind: "Deployment",
    name: deployment.name,
    namespace: deployment.namespace,
    pods: [],
    replicaSets: [...replicaSets],
    uid: deployment.uid ?? null,
  };
  const owned = new Set(
    replicaSets
      .filter((replicaSet) => replicaSet.desiredReplicas > 0)
      .map((replicaSet) => replicaSet.uid)
  );
  for (const observed of observedGroups) {
    if (
      observed.kind !== "ReplicaSet" ||
      observed.namespace !== deployment.namespace
    ) {
      continue;
    }
    const replicaSet = replicaSets.find(
      (candidate) =>
        candidate.namespace === observed.namespace &&
        candidate.name === observed.name &&
        candidate.uid === observed.uid
    );
    if (
      replicaSet &&
      owned.has(replicaSet.uid) &&
      replicaSet.ownerUid === deployment.uid
    ) {
      group.pods.push(...observed.pods);
    }
  }
  return group;
};

export const inventoryOf = (
  deployments: readonly DeploymentInventory[],
  replicaSets: readonly ReplicaSetInventory[],
  pods: readonly PodSummary[],
  statefulSets: readonly StatefulSetInventory[] = []
): Group[] => {
  const groups = groupsOf(pods);
  includeReplicaSets(groups, replicaSets);
  const setsByDeployment = replicaSetsByDeployment(deployments, replicaSets);
  for (const deployment of deployments) {
    const key = deployment.uid
      ? deploymentKey(deployment.namespace, deployment.name, deployment.uid)
      : "";
    groups.push(
      deploymentGroup(deployment, setsByDeployment.get(key) ?? [], groups)
    );
  }
  for (const workload of statefulSets) {
    const group = groups.find(
      (item) =>
        item.kind === "StatefulSet" &&
        item.name === workload.name &&
        item.namespace === workload.namespace &&
        item.uid === (workload.uid ?? null)
    );
    if (group) {
      group.statefulSet = workload;
    } else {
      groups.push({
        kind: "StatefulSet",
        name: workload.name,
        namespace: workload.namespace,
        pods: [],
        statefulSet: workload,
        uid: workload.uid ?? null,
      });
    }
  }
  return groups;
};

export const isOwnedRevision = (
  group: Group,
  deployments: readonly DeploymentInventory[]
): boolean => {
  const set = group.replicaSet;
  return (
    set !== undefined &&
    set.ownerKind === "Deployment" &&
    set.ownerUid !== null &&
    deployments.some(
      (deployment) =>
        deployment.namespace === set.namespace &&
        deployment.uid === set.ownerUid
    )
  );
};

export const healthOf = (pods: readonly PodSummary[]) => {
  const readinessKnown = pods.every(
    (pod) => pod.readyContainers !== null && pod.totalContainers > 0
  );
  const ready = pods.reduce((n, pod) => n + (pod.readyContainers ?? 0), 0);
  const containers = pods.reduce((n, pod) => n + pod.totalContainers, 0);
  const restartsKnown = pods.every((pod) => pod.restarts !== null);
  const restarts = pods.reduce((n, pod) => n + (pod.restarts ?? 0), 0);
  const readiness = readinessKnown
    ? `${ready}/${containers} containers ready`
    : "container readiness unavailable";
  const restartCount = restartsKnown
    ? `${restarts} observed restarts`
    : "restart count unavailable";
  return `${pods.filter((pod) => pod.phase === "Running").length}/${pods.length} running · ${readiness} · ${restartCount}`;
};

export const workloadService = (group: Group) =>
  serviceOf(
    group,
    group.replicaSet?.ownerKind === "Deployment"
      ? (group.replicaSet.owner ?? undefined)
      : undefined
  );

export const matches = (group: Group, filter: string, namespace?: string) => {
  const { displayName, description } = workloadService(group);
  const searchable = `${group.name} ${group.namespace} ${group.kind} ${group.uid ?? ""} ${displayName} ${description ?? ""}`;
  return (
    (namespace === undefined || namespace === group.namespace) &&
    searchable.toLocaleLowerCase().includes(filter)
  );
};

export const sortValue = (
  group: Group,
  sort: "name" | "namespace" | "kind" | "pods" | "health" | "age" | "readiness"
) => {
  if (sort === "readiness") {
    const { ready, target } = readinessOf(group);
    return ready === undefined || !target ? -1 : ready / target;
  }
  if (sort === "pods") {
    return group.pods.length;
  }
  if (sort === "health") {
    return (
      group.pods.filter((pod) => pod.phase === "Running").length /
      group.pods.length
    );
  }
  if (sort === "age") {
    return (
      group.deployment?.created ??
      group.pods.map((pod) => pod.created).toSorted()[0] ??
      ""
    );
  }
  if (sort === "namespace") {
    return group.namespace;
  }
  if (sort === "kind") {
    return group.kind;
  }
  return workloadService(group).displayName;
};

export const linkTo = (group: Group, search: WorkloadsSearch) =>
  AppRoute.Workloads.href({
    params: { "*": `${group.namespace}/${group.kind}/${group.name}` },
    search: {
      state: encodeWorkloadsSearch({ ...search, uid: group.uid ?? undefined }),
    },
  });
