import type { PodSummary } from "@homelab/domain/pod";

import { issueKindsOf, reasonLabels, reasonOf } from "../issues/issues-data.ts";

export const podState = (pod: PodSummary) => {
  if (pod.phase === "Succeeded") {
    return "Completed";
  }
  const kinds = issueKindsOf(pod);
  if (kinds.includes("unhealthy") || kinds.includes("unscheduled")) {
    return reasonLabels[reasonOf({ kinds, pod })];
  }
  if (pod.waitingReason) {
    return pod.waitingReason;
  }
  if (pod.phase === "Running" && kinds.includes("unready")) {
    return reasonLabels.readiness;
  }
  return pod.phase === "Pending" ? "Waiting to start" : pod.phase;
};
