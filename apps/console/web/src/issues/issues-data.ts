import type { PodSummary } from "@homelab/domain/pod";

export type PodIssueKind = "unhealthy" | "unscheduled" | "unready" | "restarts";

export interface PodIssue {
  readonly pod: PodSummary;
  readonly kinds: readonly PodIssueKind[];
}

// Waiting reasons are open Kubernetes strings. Only reasons that describe a
// concrete container failure are labeled unhealthy; other waiting pods can
// still appear as unready without guessing what their state means.
const unhealthyWaitingReasons = new Set([
  "CrashLoopBackOff",
  "CreateContainerConfigError",
  "CreateContainerError",
  "ErrImagePull",
  "ImagePullBackOff",
  "InvalidImageName",
  "RunContainerError",
]);

export const issueKindsOf = (pod: PodSummary): readonly PodIssueKind[] => {
  const kinds: PodIssueKind[] = [];
  if (
    pod.phase === "Failed" ||
    (pod.waitingReason !== null &&
      unhealthyWaitingReasons.has(pod.waitingReason))
  ) {
    kinds.push("unhealthy");
  }
  if (pod.phase === "Pending" && pod.nodeName === null) {
    kinds.push("unscheduled");
  }
  if (
    pod.totalContainers > 0 &&
    pod.readyContainers !== null &&
    pod.readyContainers < pod.totalContainers
  ) {
    kinds.push("unready");
  }
  if (pod.restarts !== null && pod.restarts > 0) {
    kinds.push("restarts");
  }
  return kinds;
};

export const podIssuesOf = (pods: readonly PodSummary[]): readonly PodIssue[] =>
  pods.flatMap((pod) => {
    const kinds = issueKindsOf(pod);
    return kinds.length === 0 ? [] : [{ kinds, pod }];
  });

export const matchesPodIssue = (
  issue: PodIssue,
  options: {
    readonly filter: string;
    readonly namespace: string | undefined;
    readonly status: PodIssueKind | undefined;
  }
): boolean => {
  const { pod } = issue;
  const needle = options.filter.trim().toLocaleLowerCase();
  return (
    (options.namespace === undefined || pod.namespace === options.namespace) &&
    (options.status === undefined || issue.kinds.includes(options.status)) &&
    (needle === "" ||
      [
        pod.name,
        pod.namespace,
        pod.nodeName ?? "",
        pod.waitingReason ?? "",
      ].some((value) => value.toLocaleLowerCase().includes(needle)))
  );
};
