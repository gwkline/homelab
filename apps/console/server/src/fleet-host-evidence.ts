import type { DeclaredHostIntent } from "@homelab/domain/fleet";
import { FleetTimestamp } from "@homelab/domain/fleet";
import type { MachineFleetHost } from "@homelab/domain/machine-fleet";
import {
  parseCpuQuantity,
  parseMemoryQuantity,
} from "@homelab/domain/quantity";
import { Schema } from "effect";

import type { FleetObservations } from "./fleet-observations.ts";
import type { PlacementNode } from "./fleet-placement.ts";

type Node = FleetObservations["nodes"][number];
type Pod = FleetObservations["pods"][number];
type HostImpact = MachineFleetHost["offlineImpact"];
const lastContactLimitMs = 5 * 60_000;
const timestamp = Schema.is(FleetTimestamp);

export const capacity = (value: number) =>
  Number.isFinite(value) && value >= 0 ? value : "unknown";

const podRequest = (pod: Pod, resource: "cpu" | "memory") => {
  const parse = resource === "cpu" ? parseCpuQuantity : parseMemoryQuantity;
  let steady = pod.spec.containers.reduce(
    (total, container) =>
      total + parse(container.resources?.requests?.[resource] ?? "0"),
    0
  );
  let sidecars = 0;
  let peakInit = 0;
  for (const container of pod.spec.initContainers ?? []) {
    const request = parse(container.resources?.requests?.[resource] ?? "0");
    peakInit = Math.max(peakInit, sidecars + request);
    if (container.restartPolicy === "Always") {
      sidecars += request;
    }
  }
  steady += sidecars;
  const podLevel = pod.spec.resources?.requests?.[resource];
  return (
    (podLevel === undefined ? Math.max(steady, peakInit) : parse(podLevel)) +
    parse(pod.spec.overhead?.[resource] ?? "0")
  );
};

export const requestOf = (pod: Pod) => ({
  cpu: podRequest(pod, "cpu"),
  memory: podRequest(pod, "memory"),
});

export const actualRole = (
  node: Node | undefined
): MachineFleetHost["actualRole"] => {
  if (node === undefined) {
    return "unregistered";
  }
  const { labels } = node.metadata;
  if (labels === undefined) {
    return "unknown";
  }
  return "node-role.kubernetes.io/control-plane" in labels ||
    "node-role.kubernetes.io/master" in labels
    ? "control-plane-server"
    : "worker";
};

const contact = (node: Node, lease: string | undefined, nowMs: number) => {
  const ready = node.status?.conditions?.find(({ type }) => type === "Ready");
  const times = [lease, ready?.lastHeartbeatTime]
    .filter((value): value is string => timestamp(value))
    .map((value) => new Date(value).getTime())
    .filter((value) => value <= nowMs);
  const time = Math.max(...times);
  const unreachable =
    ready?.status === "Unknown" ||
    node.spec?.taints?.some(
      ({ key }) => key === "node.kubernetes.io/unreachable"
    ) === true;
  const notReady =
    ready?.status === "False" ||
    node.spec?.taints?.some(
      ({ key }) => key === "node.kubernetes.io/not-ready"
    ) === true;
  const reason = readinessReason(
    unreachable,
    notReady,
    time,
    nowMs,
    ready?.status
  );
  return {
    lastSeenAt: Number.isFinite(time) ? new Date(time).toISOString() : null,
    ready: reason === null,
    reason,
  };
};

const readinessReason = (
  unreachable: boolean,
  notReady: boolean,
  time: number,
  nowMs: number,
  status?: string
) => {
  if (unreachable) {
    return "The cluster cannot reach this machine. Its power state was not measured.";
  }
  if (!Number.isFinite(time)) {
    return "No contact time was reported. Readiness cannot be confirmed.";
  }
  if (nowMs - time > lastContactLimitMs) {
    return "The last contact is stale. Readiness cannot be confirmed.";
  }
  if (notReady) {
    return "The cluster reports that this machine is not ready.";
  }
  return status === "True"
    ? null
    : "The cluster did not report readiness for this machine.";
};

export const gpuOf = (node: Node | undefined) => {
  const reported = ["nvidia.com/gpu", "amd.com/gpu"]
    .map((key) => node?.status?.allocatable?.[key])
    .filter((value): value is string => value !== undefined);
  const devices = reported.map((value) =>
    /^\d+$/u.test(value) ? Number(value) : Number.NaN
  );
  return {
    allocatableDevices:
      devices.length > 0 &&
      devices.every((value) => Number.isSafeInteger(value) && value >= 0)
        ? capacity(devices.reduce((sum, value) => sum + value, 0))
        : ("unknown" as const),
    availableVramBytes: "unknown",
    installed: "unknown",
    model: null,
  } as const;
};

export const observeNode = (
  node: Node,
  declaration: DeclaredHostIntent | undefined,
  lease: string | undefined,
  requests: ReturnType<typeof requestOf> | undefined,
  nowMs: number
) => {
  const id = node.metadata.name;
  const seen = contact(node, lease, nowMs);
  const taints = node.spec?.taints ?? [];
  const cordoned =
    node.spec?.unschedulable === true ||
    taints.some(({ key }) => key === "node.kubernetes.io/unschedulable");
  const tainted = taints.some(
    ({ effect }) => effect === "NoSchedule" || effect === "NoExecute"
  );
  const dependable =
    declaration?.availability !== "intermittent" &&
    declaration?.state !== "disabled";
  const ready = seen.ready && dependable;
  const placement: PlacementNode = {
    cpu: parseCpuQuantity(node.status?.allocatable?.cpu ?? ""),
    id,
    memory: parseMemoryQuantity(node.status?.allocatable?.memory ?? ""),
    ready,
    requests: requests ?? { cpu: 0, memory: 0 },
    schedulable: ready && !cordoned && !tainted,
  };
  return { cordoned, node, placement, seen, tainted };
};

export const declaredRole = (
  declaration: DeclaredHostIntent | undefined
): MachineFleetHost["declaredRole"] => {
  if (declaration === undefined) {
    return "unknown";
  }
  return declaration.expectedK3sRole === "server"
    ? "control-plane-server"
    : "worker";
};

export const enrollment = (
  registered: boolean,
  declaration: DeclaredHostIntent | undefined
): MachineFleetHost["enrollment"] => {
  if (registered) {
    return "enrolled";
  }
  switch (declaration?.state) {
    case "disabled": {
      return "disabled";
    }
    case "pending": {
      return "pending";
    }
    default: {
      return "unregistered";
    }
  }
};

export const computeOf = (
  metrics: PlacementNode | undefined,
  gpu: MachineFleetHost["compute"]["gpu"]
): MachineFleetHost["compute"] => ({
  allocatableCpuCores: capacity(metrics?.cpu ?? Number.NaN),
  allocatableMemoryBytes: capacity(metrics?.memory ?? Number.NaN),
  gpu,
  requestedCpuCores: capacity(metrics?.requests.cpu ?? Number.NaN),
  requestedMemoryBytes: capacity(metrics?.requests.memory ?? Number.NaN),
});

export const quorumImpact = (
  onlyServer: boolean
): HostImpact["quorumImpact"] => ({
  status: onlyServer ? "single-server-risk" : "unknown",
  summary: onlyServer
    ? "The only observed cluster management machine would be offline. Votes were not verified."
    : "Cluster voting membership and health were not observed, so continued cluster management cannot be guaranteed.",
  votingServersRemaining: "unknown",
  votingServersTotal: "unknown",
});
