// The fixture world's static catalog: the machines, namespaces, pods,
// volumes and log lines of a cluster that looks like this one, with
// the real workload names the deploy manifests carry.
import type {
  FixtureLogLine,
  FixtureMachine,
  FixtureNamespace,
  FixturePod,
  FixtureVolume,
} from "./types.ts";

// The fixture's fixed instants, parsed once in one marked place: these
// are RFC3339 constants written in the world's own terms, not clock
// reads — determinism is the package's whole contract.
// slop: fixed RFC3339 constants, not the Clock service
export const epochMs = (iso: string): number => Date.parse(iso);

export const ANCHOR_SECONDS = epochMs("2026-11-01T09:00:00Z") / 1000;

export const HOUR_MS = 3_600_000;

export const NAMESPACES: readonly FixtureNamespace[] = [
  {
    created: "2026-11-19T18:24:07Z",
    name: "agents",
    phase: "Active",
    podSecurity: {
      audit: "restricted",
      enforce: "restricted",
      warn: "restricted",
    },
  },
  {
    created: "2026-10-07T18:18:41Z",
    name: "kube-system",
    phase: "Active",
    podSecurity: {
      audit: null,
      enforce: "privileged",
      warn: null,
    },
  },
  {
    created: "2026-11-06T09:12:55Z",
    name: "cosign-system",
    phase: "Active",
    podSecurity: {
      audit: "restricted",
      enforce: "baseline",
      warn: "restricted",
    },
  },
  {
    created: "2026-11-24T07:03:20Z",
    name: "sandbox",
    phase: "Active",
    podSecurity: {
      audit: "restricted",
      enforce: "restricted",
      warn: "restricted",
    },
  },
];

// Five machines: a control-plane with the memory, three agents, and a
// builder whose disk fills — the real fleet's shape.
export const MACHINES: readonly FixtureMachine[] = [
  {
    cpuCores: 32,
    created: "2026-11-01T09:00:00Z",
    disk: { base: 58, creepPerDay: 0.05 },
    internalIp: "10.0.0.10",
    memoryGiB: 64,
    name: "server",
    ready: true,
    roles: ["control-plane"],
  },
  {
    cpuCores: 16,
    created: "2026-11-01T09:00:00Z",
    disk: { base: 71, creepPerDay: 0.02 },
    internalIp: "10.0.0.11",
    memoryGiB: 32,
    name: "agent-1",
    ready: true,
    roles: ["agent"],
  },
  {
    cpuCores: 16,
    created: "2026-11-01T09:00:00Z",
    disk: { base: 46, creepPerDay: 0.03 },
    internalIp: "10.0.0.12",
    memoryGiB: 32,
    name: "agent-2",
    ready: true,
    roles: ["agent"],
  },
  {
    cpuCores: 8,
    created: "2026-11-01T09:00:00Z",
    disk: null,
    internalIp: "10.0.0.13",
    memoryGiB: 16,
    name: "agent-3",
    ready: true,
    roles: ["agent"],
  },
  {
    cpuCores: 16,
    created: "2026-11-01T09:00:00Z",
    disk: { base: 82, creepPerDay: 0.06 },
    internalIp: "10.0.0.14",
    memoryGiB: 32,
    name: "build-1",
    ready: true,
    roles: ["agent"],
  },
];

export const PODS: readonly FixturePod[] = [
  {
    created: "2026-11-02T09:00:00Z",
    name: "panel",
    namespace: "agents",
    nodeName: "server",
    phase: "Running",
    restarts: 0,
    waitingReason: null,
  },
  {
    created: "2026-11-05T09:00:00Z",
    name: "knowledge-retrieval",
    namespace: "agents",
    nodeName: "server",
    phase: "Running",
    restarts: 2,
    waitingReason: null,
  },
  {
    created: "2026-12-01T08:00:00Z",
    name: "worker-x",
    namespace: "sandbox",
    nodeName: "agent-2",
    phase: "Running",
    restarts: 0,
    waitingReason: null,
  },
  {
    created: "2026-12-06T14:00:00Z",
    name: "crashy",
    namespace: "sandbox",
    nodeName: "agent-2",
    phase: "Running",
    restarts: 4,
    waitingReason: null,
  },
  {
    created: "2026-12-07T03:00:00Z",
    name: "done-job",
    namespace: "sandbox",
    nodeName: "agent-2",
    phase: "Succeeded",
    restarts: 0,
    waitingReason: null,
  },
  {
    created: "2026-12-08T02:00:00Z",
    name: "builder-7",
    namespace: "sandbox",
    nodeName: "build-1",
    phase: "Running",
    restarts: 1,
    waitingReason: null,
  },
  {
    created: "2026-12-08T04:00:00Z",
    name: "builder-8",
    namespace: "sandbox",
    nodeName: "build-1",
    phase: "Running",
    restarts: 0,
    waitingReason: null,
  },
];

// The PVCs ADR-005 provisioned, on the nodes their workloads run.
export const VOLUMES: readonly FixtureVolume[] = [
  {
    capacityGiB: 20,
    name: "postgres",
    namespace: "agents",
    node: "server",
    readOnly: false,
  },
  {
    capacityGiB: 20,
    name: "hermes",
    namespace: "agents",
    node: "agent-1",
    readOnly: false,
  },
  {
    capacityGiB: 20,
    name: "t3code",
    namespace: "agents",
    node: "agent-2",
    readOnly: false,
  },
  {
    capacityGiB: 20,
    name: "work-t3code",
    namespace: "agents",
    node: "agent-2",
    readOnly: false,
  },
  {
    capacityGiB: 1,
    name: "panel-stats",
    namespace: "agents",
    node: "server",
    readOnly: false,
  },
  {
    capacityGiB: 1,
    name: "cloudbeaver",
    namespace: "agents",
    node: "agent-1",
    readOnly: false,
  },
];

export const LOG_LINES: readonly FixtureLogLine[] = [
  {
    at: epochMs("2026-12-08T10:00:00Z"),
    line: "listening on :3001",
    pod: "panel",
  },
  {
    at: epochMs("2026-12-08T10:00:01Z"),
    line: "retrieval service ready",
    pod: "knowledge-retrieval",
  },
  {
    at: epochMs("2026-12-06T14:30:00Z"),
    line: "back-off 40s restarting failed container",
    pod: "crashy",
  },
];
