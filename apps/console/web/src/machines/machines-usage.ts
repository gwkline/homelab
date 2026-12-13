import type { MachineUsage, MachineUsageIssue } from "@homelab/api/machines";
import { Meter } from "@homelab/design/Meter";
import type { Machine } from "@homelab/domain/machine";
import type { Html } from "effect/ui/html";

// The usage thresholds the whole console shares: comfortable below
// sixty percent, a warning band to eighty, danger past ninety-five.
// Fractions, because the Meter speaks fractions of capacity.
export const USAGE_THRESHOLDS = [
  { at: 0.6, status: "ok" as const },
  { at: 0.8, status: "warn" as const },
  { at: 0.95, status: "danger" as const },
];

// Each reading is looked up alone: presence is per reading, so a node
// without a disk claim still shows its CPU and memory.
export const percentOf = (
  entry: MachineUsage | undefined,
  field: "cpu" | "memory" | "disk"
): number | undefined => {
  if (entry === undefined) {
    return undefined;
  }
  if (field === "cpu") {
    return entry.cpuPercent;
  }
  if (field === "memory") {
    return entry.memoryPercent;
  }
  return entry.diskPercent;
};

// A usage cell as the reference slice renders it: the Meter carries the
// fraction with the shared thresholds and its number, an over-capacity
// reading is the issue mark it became on the server — never a clamped
// number — and absence is the dash, not a zero.
export const UsageCell = <M>(
  h: Html.H<M>,
  machine: Machine,
  usage: ReadonlyMap<string, MachineUsage>,
  issues: ReadonlyMap<string, MachineUsageIssue>,
  field: "cpu" | "memory" | "disk"
) => {
  const issue = issues.get(`${machine.name}:${field}`);
  if (issue !== undefined) {
    return h.span
      .attrs({
        "data-status": "danger",
        title: `${issue.value.toFixed(0)}% of ${issue.field} capacity — the query or the node's capacity is wrong`,
      })
      .class("usage-issue")
      .children(`⚠ ${issue.value.toFixed(0)}%`);
  }
  const percent = percentOf(usage.get(machine.name), field);
  return Meter(h, {
    label: `${field === "disk" ? "fullest observed PVC utilization" : `${field} usage`} of ${machine.name}`,
    thresholds: USAGE_THRESHOLDS,
    value: percent === undefined ? undefined : percent / 100,
  });
};
