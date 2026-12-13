import type { MachineUsage } from "@homelab/api/machines";

export type CapacityField = "cpuPercent" | "memoryPercent" | "diskPercent";

// Summarize only observed machine readings. A missing metric contributes
// nothing to the mean and an entirely absent metric stays unavailable.
export const meanUsage = (
  usage: readonly MachineUsage[],
  field: CapacityField
): number | null => {
  const values: number[] = [];
  for (const entry of usage) {
    const value = entry[field];
    if (typeof value === "number") {
      values.push(value);
    }
  }
  if (values.length === 0) {
    return null;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
};
