import type { PodSummary } from "@homelab/domain/pod";

export interface NamespaceCounts {
  failed: number;
  pending: number;
  pods: number;
  ready: number;
  readyUnknown: number;
  restarts: number | null;
  restartTotalsUnknown: number;
}

export const namespaceColumns = [
  "name",
  "pods",
  "ready",
  "pending",
  "failed",
  "restarts",
] as const;

export const namespaceGroupsOf = (pods: readonly PodSummary[]) => {
  const groups = new Map<string, NamespaceCounts>();
  for (const pod of pods) {
    const counts = groups.get(pod.namespace) ?? {
      failed: 0,
      pending: 0,
      pods: 0,
      ready: 0,
      readyUnknown: 0,
      restartTotalsUnknown: 0,
      restarts: 0,
    };
    counts.pods += 1;
    if (pod.phase === "Pending") {
      counts.pending += 1;
    }
    if (pod.phase === "Failed") {
      counts.failed += 1;
    }
    if (
      pod.readyContainers !== null &&
      pod.totalContainers > 0 &&
      pod.readyContainers === pod.totalContainers
    ) {
      counts.ready += 1;
    } else if (pod.readyContainers === null || pod.totalContainers === 0) {
      counts.readyUnknown += 1;
    }
    if (pod.restarts === null) {
      counts.restartTotalsUnknown += 1;
      counts.restarts = null;
    } else if (counts.restarts !== null) {
      counts.restarts += pod.restarts;
    }
    groups.set(pod.namespace, counts);
  }
  return groups;
};

export const namespaceFreshness = (
  status: "live" | "reconnecting" | "permission-denied"
) => {
  if (status === "live") {
    return "Live";
  }
  if (status === "reconnecting") {
    return "Stale · reconnecting";
  }
  return "Access denied · showing last observed pods";
};

const compareNamespaceValues = (
  left: string | number,
  right: string | number
) => {
  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }
  return String(left).localeCompare(String(right));
};

export const compareNamespaceRows = (
  left: NamespaceCounts & { readonly name: string },
  right: NamespaceCounts & { readonly name: string },
  column: (typeof namespaceColumns)[number],
  direction: number
) => {
  const leftValue = left[column];
  const rightValue = right[column];
  if (leftValue === null) {
    return rightValue === null ? 0 : 1;
  }
  if (rightValue === null) {
    return -1;
  }
  return (
    direction * compareNamespaceValues(leftValue, rightValue) ||
    left.name.localeCompare(right.name)
  );
};
