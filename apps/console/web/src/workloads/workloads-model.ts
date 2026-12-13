import type { PodsWatch } from "@homelab/api/machines";
import type { PodSummary } from "@homelab/domain/pod";

import { AppRoute } from "../registry/routes.ts";
import { encodeWorkloadsSearch } from "./workloads-search.ts";

export interface Group {
  namespace: string;
  kind: string;
  name: string;
  uid: string | null;
  pods: PodSummary[];
}
export const identity = (group: Group) =>
  `${group.namespace}\u0000${group.kind}\u0000${group.name}\u0000${group.uid ?? ""}`;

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

export const matches = (group: Group, filter: string, namespace?: string) =>
  (namespace === undefined || namespace === group.namespace) &&
  (!filter ||
    `${group.name} ${group.namespace} ${group.kind} ${group.uid ?? ""}`
      .toLocaleLowerCase()
      .includes(filter));

export const sortValue = (
  group: Group,
  sort: "name" | "namespace" | "kind" | "pods" | "health" | "age"
) => {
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
    return group.pods.map((pod) => pod.created).toSorted()[0] ?? "";
  }
  if (sort === "namespace") {
    return group.namespace;
  }
  if (sort === "kind") {
    return group.kind;
  }
  return group.name;
};

export const freshness = (status: PodsWatch["status"]) => {
  if (status === "live") {
    return "Live";
  }
  if (status === "reconnecting") {
    return "Reconnecting · showing last observed pods";
  }
  return "Access denied · showing last observed pods";
};

export const linkTo = (group: Group) =>
  AppRoute.Workloads.href({
    params: { "*": `${group.namespace}/${group.kind}/${group.name}` },
    search: { state: encodeWorkloadsSearch({ uid: group.uid ?? undefined }) },
  });
