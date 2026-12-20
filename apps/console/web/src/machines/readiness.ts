import type { Machine } from "@homelab/domain/machine";

export const machineState = (
  machine: Pick<Machine, "ready" | "conditions">
) => {
  if (machine.ready) {
    return "Ready";
  }
  return machine.conditions?.some(
    (c) => c.type === "Ready" && c.status === "Unknown"
  )
    ? "Readiness unknown"
    : "Not ready";
};
