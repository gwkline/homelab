import type { FleetSnapshotResponse } from "@homelab/api/machines";
import { StatusDot } from "@homelab/design/Status";
import type { Machine } from "@homelab/domain/machine";
import { simulateOfflineImpact } from "@homelab/domain/machine-fleet";
import type { MachineFleetHost } from "@homelab/domain/machine-fleet";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import { ReloadLink } from "../shell/reload-link.ts";

import "./machine-fleet.css";

type Snapshot = NonNullable<FleetSnapshotResponse["snapshot"]>;
type PublishedNumber = MachineFleetHost["compute"]["requestedCpuCores"];

export interface FleetEvidence {
  readonly notice: string | null;
  readonly snapshot: Snapshot | null;
}

const readFailed = "Fleet snapshot unavailable";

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
    return { notice: readFailed, snapshot: null };
  }
  if (!AsyncResult.isSuccess(result)) {
    return { notice: null, snapshot: null };
  }
  const { snapshot, status } = result.value;
  return status === "ok"
    ? { notice: null, snapshot }
    : { notice: snapshotNotices[status], snapshot: null };
};

export const FleetNotice = <M>(
  h: Html.H<M>,
  notice: string | null,
  href: string
) =>
  notice === null
    ? null
    : h.p
        .attrs({ role: "status" })
        .class("fleet-notice")
        .children(
          StatusDot(h, "warn", notice),
          " · Published signals are unknown.",
          // A failed read reloads; the other notices describe the file itself.
          ...(notice === readFailed ? [" ", ReloadLink(h, "Retry", href)] : [])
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
  return host.declaredRole === host.actualRole ||
    host.declaredRole === "unknown"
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
  `${date.slice(0, 10)} ${date.slice(11)}`
    .replace(/\.\d+/u, "")
    .replace("Z", " UTC");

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

const bucketLabel = (bucket: MachineFleetHost["storage"]["system"]) => {
  const parts = (
    [
      [bucket.usedBytes, "used"],
      [bucket.freeBytes, "free"],
      [bucket.capacityBytes, "capacity"],
    ] as const
  ).flatMap(([value, label]) =>
    value === "unknown" ? [] : [`${bytesLabel(value)} ${label}`]
  );
  if (parts.length === 0) {
    return "Not measured";
  }
  if (bucket.usedBytes === "unknown" && bucket.freeBytes === "unknown") {
    parts.push("usage not measured");
  }
  return parts.join(" · ");
};

export const storageOf = (host: MachineFleetHost | undefined) =>
  (
    [
      ["System", "system"],
      ["Scratch", "scratch"],
      ["Physical volumes", "physicalVolumes"],
      ["PVCs", "pvcs"],
    ] as const
  ).map(([label, key]) => ({
    label,
    value: host === undefined ? "Unknown" : bucketLabel(host.storage[key]),
  }));

// Published facts worth a list row. Unmeasured signals are explained once on
// the machine page instead of repeating "Unknown" down the list.
export const listFacts = (host: MachineFleetHost | undefined) => {
  if (host === undefined) {
    return {};
  }
  const { compute, draining, lastSeenAt, modelEligibility } = host;
  const headroom = headroomOf(host);
  const gpu = gpuOf(host);
  return {
    availability:
      host.availability === "unknown" ? undefined : host.availability,
    cpu:
      compute.allocatableCpuCores === "unknown" &&
      compute.requestedCpuCores === "unknown"
        ? undefined
        : headroom.cpu,
    drain: draining === true ? drainingOf(host) : undefined,
    gpu:
      [
        compute.gpu.installed === "unknown" ? null : gpu.installed,
        compute.gpu.availableVramBytes === "unknown"
          ? null
          : `VRAM ${gpu.vram}`,
      ]
        .filter((part) => part !== null)
        .join(" · ") || undefined,
    memory:
      compute.allocatableMemoryBytes === "unknown" &&
      compute.requestedMemoryBytes === "unknown"
        ? undefined
        : headroom.memory,
    model:
      modelEligibility.status === "unknown"
        ? undefined
        : modelEligibilityOf(host),
    seen: lastSeenAt === null ? undefined : lastSeenOf(host),
  };
};

type OfflineImpact = ReturnType<typeof simulateOfflineImpact>;

const stoppedBy = ({
  confirmedSurvivors,
  dependentRoutes,
  singleHostOrPinnedOutages,
}: OfflineImpact) => {
  const outages = singleHostOrPinnedOutages.filter(
    (outage) =>
      outage.kind !== "storage" &&
      !(
        outage.kind === "workload" &&
        confirmedSurvivors.some(
          (survivor) =>
            survivor.kind === "workload" && survivor.name === outage.name
        )
      )
  );
  // The publisher words a route's reason as its backend service's verdict.
  const routes = dependentRoutes.filter((route) =>
    outages.some(
      ({ kind, name, reason }) =>
        kind === "service" && route.reason === `${name}: ${reason}`
    )
  );
  return [...new Set([...outages, ...routes].map(({ name }) => name))];
};

const riskOf = (impact: OfflineImpact) => {
  const { status } = impact.quorumImpact;
  if (status === "quorum-loss") {
    return "Quorum loss";
  }
  if (status === "single-server-risk") {
    return "Single-server risk";
  }
  const volume = impact.singleHostOrPinnedOutages.find(
    ({ kind }) => kind === "storage"
  );
  if (volume !== undefined) {
    return `Pinned volume: ${volume.name}`;
  }
  if (impact.capacityBlockers.length > 0) {
    return "Capacity blocked";
  }
  if (impact.maintenanceBlockers.length > 0) {
    return "Review before maintenance";
  }
  return impact.unknowns.length > 0 ? "Not verified" : "No outage reported";
};

export const offlineSummary = (
  host: MachineFleetHost | undefined,
  hosts: readonly MachineFleetHost[],
  liveMachines: Parameters<typeof simulateOfflineImpact>[2]
) => {
  if (host === undefined) {
    return "Not assessed";
  }
  const impact = simulateOfflineImpact(host, hosts, liveMachines);
  const stops = stoppedBy(impact);
  if (stops.length === 0) {
    return riskOf(impact);
  }
  const more = stops.length > 2 ? ` +${stops.length - 2} more` : "";
  return `Stops ${stops.slice(0, 2).join(", ")}${more}`;
};
