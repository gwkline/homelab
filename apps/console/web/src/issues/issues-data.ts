import type { PodSummary } from "@homelab/domain/pod";

// `restarts` remains a URL-compatible filter value, but historical restart
// counts are deliberately not projected as a current issue signal.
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
    (pod.phase === "Pending" || pod.phase === "Running") &&
    pod.totalContainers > 0 &&
    pod.readyContainers !== null &&
    pod.readyContainers < pod.totalContainers
  ) {
    kinds.push("unready");
  }
  return kinds;
};

export const podIssuesOf = (pods: readonly PodSummary[]): readonly PodIssue[] =>
  pods.flatMap((pod) => {
    const kinds = issueKindsOf(pod);
    return kinds.length === 0 ? [] : [{ kinds, pod }];
  });

export const reasons = [
  "failed",
  "restarting",
  "image",
  "startup",
  "readiness",
  "machine",
] as const;

export const reasonLabels = {
  failed: "Instance failed",
  image: "Can’t download the application image",
  machine: "Waiting for a machine",
  readiness: "Not ready",
  restarting: "Keeps restarting after exiting",
  startup: "Container problem",
} as const;
export type IssueReason = keyof typeof reasonLabels;

// An instance can match multiple status filters. Count it once under the
// most specific symptom so group totals agree with the number of instances.
export const reasonOf = ({ kinds, pod }: PodIssue): IssueReason => {
  if (pod.phase === "Failed") {
    return "failed";
  }
  if (pod.waitingReason === "CrashLoopBackOff") {
    return "restarting";
  }
  if (
    ["ErrImagePull", "ImagePullBackOff", "InvalidImageName"].includes(
      pod.waitingReason ?? ""
    )
  ) {
    return "image";
  }
  if (kinds.includes("unhealthy")) {
    return "startup";
  }
  return kinds.includes("unscheduled") ? "machine" : "readiness";
};

export const issueSummaryOf = (issue: PodIssue): string => {
  const reason = reasonOf(issue);
  const { pod } = issue;
  if (reason === "readiness" && pod.readyContainers !== null) {
    return `${pod.readyContainers} of ${pod.totalContainers} ${pod.totalContainers === 1 ? "container" : "containers"} ready`;
  }
  return reasonLabels[reason];
};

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
        reasonLabels[reasonOf(issue)],
        issueSummaryOf(issue),
        pod.name,
        pod.namespace,
        pod.nodeName ?? "",
        pod.waitingReason ?? "",
      ].some((value) => value.toLocaleLowerCase().includes(needle)))
  );
};

export const emptyMessage = (total: number, live: boolean) => {
  if (total > 0) {
    return "No matching issues. Try clearing a filter.";
  }
  return live
    ? "No issues detected in observed instances."
    : "No issues were reported at the last check.";
};
