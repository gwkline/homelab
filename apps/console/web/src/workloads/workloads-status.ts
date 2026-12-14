import type { PodSummary } from "@homelab/domain/pod";

export const appStatusOf = (pods: readonly PodSummary[]): string => {
  if (pods.length === 0) {
    return "Status unknown";
  }
  const completed = pods.filter((pod) => pod.phase === "Succeeded").length;
  const failed = pods.filter((pod) => pod.phase === "Failed").length;
  const active = pods.filter(
    (pod) => pod.phase !== "Succeeded" && pod.phase !== "Failed"
  );
  const parts: string[] = [];
  if (failed > 0) {
    parts.push(`${failed} failed`);
  }
  const waitingReasons = [
    ...new Set(
      active.flatMap((pod) =>
        pod.waitingReason === null ? [] : [pod.waitingReason]
      )
    ),
  ];
  if (waitingReasons.length > 0) {
    parts.push(`Waiting · ${waitingReasons.join(", ")}`);
  }
  if (active.length > 0) {
    const readyKnown = active.every(
      (pod) => pod.readyContainers !== null && pod.totalContainers > 0
    );
    if (readyKnown) {
      const ready = active.reduce(
        (count, pod) => count + (pod.readyContainers ?? 0),
        0
      );
      const total = active.reduce(
        (count, pod) => count + pod.totalContainers,
        0
      );
      parts.push(`${ready}/${total} active containers ready`);
    } else {
      parts.push("Readiness unavailable");
    }
  }
  if (completed > 0) {
    parts.push(`${completed} completed`);
  }
  if (parts.length === 0) {
    return "Status unknown";
  }
  return failed === 0 && active.length === 0 ? "Completed" : parts.join(" · ");
};
