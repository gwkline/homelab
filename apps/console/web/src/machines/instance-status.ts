import type { PodSummary } from "@homelab/domain/pod";

import { issueKindsOf } from "../issues/issues-data.ts";
import { podState } from "../pods/pod-state.ts";

export const needsAttention = (pod: PodSummary) => issueKindsOf(pod).length > 0;
export const instanceStatus = (pod: PodSummary) => {
  const kinds = issueKindsOf(pod);
  const state = podState(pod);
  if (kinds.length) {
    return {
      kind: kinds.includes("unhealthy") ? "danger" : "warn",
      label: state,
    } as const;
  }
  if (pod.phase === "Running" && !pod.waitingReason) {
    return pod.readyContainers === null || pod.totalContainers < 1
      ? ({ kind: "unknown", label: "Readiness unknown" } as const)
      : ({ kind: "ok", label: "Ready" } as const);
  }
  if (pod.phase === "Succeeded") {
    return { kind: "neutral", label: state } as const;
  }
  return {
    kind: pod.phase === "Unknown" ? "unknown" : "warn",
    label: state,
  } as const;
};
