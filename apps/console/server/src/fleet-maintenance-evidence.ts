import type { MachineFleetHost } from "@homelab/domain/machine-fleet";

import type { observeNode } from "./fleet-host-evidence.ts";
import { capacity } from "./fleet-host-evidence.ts";
import type { ImpactItem } from "./fleet-placement.ts";

type HostImpact = MachineFleetHost["offlineImpact"];
const note = (name: string, reason: string): ImpactItem => ({
  kind: "unknown",
  name,
  reason,
});

export const machineEvidence = (
  entry: ReturnType<typeof observeNode> | undefined,
  generatedAt: string,
  opportunistic: boolean,
  onlyServer: boolean,
  interruption: boolean,
  hasUnlisted: boolean
) => {
  const unknowns: ImpactItem[] = [];
  const maintenanceBlockers: HostImpact["maintenanceBlockers"][number][] = [];
  const addBlocker = (code: string, summary: string) =>
    maintenanceBlockers.push({ code, observedAt: generatedAt, summary });
  if (opportunistic) {
    unknowns.push(
      note(
        "On-demand availability",
        "This machine is declared available on demand and may intentionally be asleep. Its actual power state is not measured."
      )
    );
  }
  if (entry === undefined) {
    unknowns.push(
      note(
        "Cluster enrollment",
        "This machine is declared but not registered with the cluster. No readiness, compute or storage is confirmed."
      )
    );
  } else {
    if (entry.seen.reason !== null) {
      unknowns.push(note("Machine readiness", entry.seen.reason));
      addBlocker(
        "READINESS_UNVERIFIED",
        "This machine is not confirmed ready. Check reachability before maintenance."
      );
    }
    if (entry.cordoned) {
      addBlocker(
        "NEW_WORK_BLOCKED",
        "This machine is closed to new work. That does not confirm its existing work has moved."
      );
    } else if (entry.tainted) {
      addBlocker(
        "PLACEMENT_RESTRICTED",
        "This machine has scheduling or eviction restrictions; not all work can run here."
      );
    }
    if (
      capacity(entry.placement.cpu) === "unknown" ||
      capacity(entry.placement.memory) === "unknown"
    ) {
      unknowns.push(
        note(
          "Compute capacity",
          "The cluster did not report usable CPU and memory limits for this machine."
        )
      );
    }
    if (
      capacity(entry.placement.requests.cpu) === "unknown" ||
      capacity(entry.placement.requests.memory) === "unknown"
    ) {
      unknowns.push(
        note(
          "Compute requests",
          "Some reservations could not be read, so total requested CPU or memory is unknown."
        )
      );
    }
  }
  if (interruption) {
    addBlocker(
      "INTERRUPTION_RISK",
      "Review the work or storage that would be interrupted before taking this machine offline."
    );
  }
  if (onlyServer) {
    addBlocker(
      "SOLE_CONTROL_PLANE",
      "This is the only observed machine managing the cluster. Taking it offline can prevent management and recovery."
    );
  }
  if (hasUnlisted) {
    unknowns.push(
      note(
        "Unlisted machines",
        "Some machines do not have a publishable logical identifier."
      )
    );
  }
  return { maintenanceBlockers, unknowns };
};
