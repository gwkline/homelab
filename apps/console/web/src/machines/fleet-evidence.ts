import type { FleetSnapshotResponse } from "@homelab/api/machines";
import { StatusDot } from "@homelab/design/Status";
import type { Machine } from "@homelab/domain/machine";
import type { MachineFleetHost } from "@homelab/domain/machine-fleet";
import type { PersonalCoverage } from "@homelab/domain/personal-coverage";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import "./machine-fleet.css";

type Snapshot = NonNullable<FleetSnapshotResponse["snapshot"]>;
type PublishedNumber = MachineFleetHost["compute"]["requestedCpuCores"];

export interface FleetEvidence {
  readonly coverage?: PersonalCoverage;
  readonly notice: string | null;
  readonly snapshot: Snapshot | null;
}

const snapshotNotices = {
  malformed: "Fleet snapshot has an invalid format",
  stale: "Fleet snapshot is stale",
  unconfigured: null,
  unreadable: "Fleet snapshot could not be read",
} as const;

export const fleetEvidenceOf = <E>(
  result: AsyncResult.AsyncResult<FleetSnapshotResponse, E>
): FleetEvidence => {
  if (AsyncResult.isFailure(result)) {
    return { notice: "Fleet snapshot unavailable", snapshot: null };
  }
  if (!AsyncResult.isSuccess(result)) {
    return { notice: null, snapshot: null };
  }
  const { snapshot, status } = result.value;
  // A personal snapshot has no host inventory, so no machine is assessed or
  // reported as unregistered from it.
  if (snapshot?.coverage) {
    return {
      coverage: snapshot.coverage,
      notice:
        status === "ok"
          ? "Fleet snapshot covers personal workloads only"
          : snapshotNotices[status],
      snapshot: null,
    };
  }
  return status === "ok"
    ? { notice: null, snapshot }
    : { notice: snapshotNotices[status], snapshot: null };
};

export const FleetNotice = <M>(h: Html.H<M>, notice: string | null) =>
  notice === null
    ? null
    : h.p
        .attrs({ role: "status" })
        .class("fleet-notice")
        .children(
          StatusDot(h, "warn", notice),
          " · Published signals are unknown."
        );

const roles = {
  "control-plane-server": "Control-plane server",
  unknown: "Unknown",
  unregistered: "Unregistered",
  worker: "Worker",
} as const;

export const fleetRole = (role: MachineFleetHost["actualRole"] = "unknown") =>
  roles[role];

export const fleetRoleSummary = (
  machine: Pick<Machine, "name" | "roles">,
  inventory: ReadonlyMap<string, MachineFleetHost> | undefined
) => {
  if (inventory === undefined) {
    return machine.roles.join(", ") || "Unknown";
  }
  const host = inventory.get(machine.name);
  if (host === undefined || host.actualRole === "unregistered") {
    return "Unregistered";
  }
  const actual = fleetRole(host.actualRole);
  return host.declaredRole === host.actualRole
    ? actual
    : `${fleetRole(host.declaredRole)} (actual: ${actual})`;
};

export const availabilityOf = (host: MachineFleetHost | undefined) =>
  host === undefined || host.availability === "unknown"
    ? "Unknown"
    : host.availability;

const eligibility = {
  ineligible: "Ineligible",
  unknown: "Unknown",
  verified: "Verified",
};

export const modelEligibilityOf = (host: MachineFleetHost | undefined) =>
  eligibility[host?.modelEligibility.status ?? "unknown"];

const booleanLabel = (
  value: MachineFleetHost["draining"] | undefined,
  yes: string,
  no: string
) => {
  if (typeof value === "boolean") {
    return value ? yes : no;
  }
  return "Unknown";
};

export const drainingOf = (host: MachineFleetHost | undefined) =>
  booleanLabel(host?.draining, "Draining", "Not draining");

export const timeLabel = (date: string) =>
  `${date.slice(0, 10)} ${date.slice(11)}`.replace("Z", " UTC");

export const lastSeenOf = (host: MachineFleetHost | undefined) =>
  host?.lastSeenAt ? timeLabel(host.lastSeenAt) : "Unknown";

const numberLabel = (value: PublishedNumber | undefined) =>
  value === undefined || value === "unknown" ? "Unknown" : String(value);

const cores = (value: PublishedNumber | undefined) =>
  value === undefined || value === "unknown" ? "Unknown" : `${value} cores`;

const bytesLabel = (value: PublishedNumber | undefined) => {
  if (value === undefined || value === "unknown") {
    return "Unknown";
  }
  if (value < 1024 ** 2) {
    return `${value} B`;
  }
  if (value < 1024 ** 3) {
    return `${Number((value / 1024 ** 2).toFixed(1))} MiB`;
  }
  return `${Number((value / 1024 ** 3).toFixed(1))} GiB`;
};

export const headroomOf = (host: MachineFleetHost | undefined) => ({
  cpu: `${cores(host?.compute.allocatableCpuCores)} / ${cores(host?.compute.requestedCpuCores)}`,
  memory: `${bytesLabel(host?.compute.allocatableMemoryBytes)} / ${bytesLabel(host?.compute.requestedMemoryBytes)}`,
});

export const gpuOf = (host: MachineFleetHost | undefined) => {
  const gpu = host?.compute.gpu;
  return {
    devices: numberLabel(gpu?.allocatableDevices),
    installed: booleanLabel(gpu?.installed, "Installed", "Not installed"),
    model: gpu?.model ?? "Unknown",
    vram: bytesLabel(gpu?.availableVramBytes),
  };
};

export const storageOf = (host: MachineFleetHost | undefined) =>
  (
    [
      ["System", "system"],
      ["Scratch", "scratch"],
      ["Physical volumes", "physicalVolumes"],
      ["PVCs", "pvcs"],
    ] as const
  ).map(([label, key]) => {
    const bucket = host?.storage[key];
    return {
      label,
      value: `${bytesLabel(bucket?.usedBytes)} used · ${bytesLabel(bucket?.freeBytes)} free · ${bytesLabel(bucket?.capacityBytes)} capacity`,
    };
  });
