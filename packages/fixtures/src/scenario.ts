// The named scenarios: the world, edited into a state the real cluster
// has actually been in. Each is a plain transform of the healthy world,
// so the servers (SP-16) serve one shape and the scenario only changes
// data — never the wire format.
import type { FixtureWorld } from "./types.ts";
import { fixtureWorld } from "./world.ts";

export type ScenarioName =
  | "api-denied"
  | "crashloop"
  | "disk-full"
  | "healthy"
  | "metrics-outage"
  | "node-down";

// The machine a node-down takes with it: chosen because losing it
// leaves every PVC-backed workload alone, like a real failure would.
const LOST_MACHINE = "agent-3";

// The signature of each scenario, as data, for the servers to read:
// which backing API answers and how.
export interface ScenarioFlags {
  // The metrics API refuses (VM unreachable): queries surface a
  // connection error, the k8s answers keep flowing.
  readonly metricsDown: boolean;
  // The k8s API answers every request with 401/403: the fold reports
  // the permission failure instead of silence.
  readonly kubernetesDown: boolean;
}

const healthyFlags: ScenarioFlags = {
  kubernetesDown: false,
  metricsDown: false,
};

// healthy: five Ready machines, every pod Running, disk under 90%.
const healthy = (world: FixtureWorld): FixtureWorld => world;

// node-down: agent-3 goes NotReady and its pods go with it, the way
// the API server actually reports a lost node — pods Unknown or gone,
// a NodeNotReady event on the record.
const nodeDown = (world: FixtureWorld): FixtureWorld => ({
  ...world,
  events: [
    ...world.events,
    {
      count: 1,
      involvedObject: { kind: "Node", name: LOST_MACHINE },
      message: `Node ${LOST_MACHINE} status is now: NodeNotReady`,
      reason: "NodeNotReady",
      type: "Warning",
    },
  ],
  machines: world.machines.map((machine) =>
    machine.name === LOST_MACHINE ? { ...machine, ready: false } : machine
  ),
  pods: world.pods.filter((pod) => pod.nodeName !== LOST_MACHINE),
});

// crashloop: crashy is mid-loop — phase Running with a waiting reason
// and restarts climbing, exactly the shape `kubectl get pods` shows.
const crashloop = (world: FixtureWorld): FixtureWorld => ({
  ...world,
  pods: world.pods.map((pod) =>
    pod.name === "crashy"
      ? {
          ...pod,
          created: "2026-12-08T09:41:00Z",
          phase: "Running" as const,
          restarts: pod.restarts + 11,
          waitingReason: "CrashLoopBackOff",
        }
      : pod
  ),
});

// disk-full: build-1's node filesystem is over 95% — the creep wins.
// The percentage lives in the metric samples, so the edit is there.
const diskFull = (world: FixtureWorld): FixtureWorld => ({
  ...world,
  events: [
    ...world.events,
    {
      count: 3,
      involvedObject: { kind: "Node", name: "build-1" },
      message: "Disk pressure on build-1: filesystem over 95%",
      reason: "DiskPressure",
      type: "Warning",
    },
  ],
  metricSeries: world.metricSeries.map((series) =>
    series.labels.node === "build-1"
      ? {
          ...series,
          samples: series.samples.map((sample) => ({
            at: sample.at,
            value: 96.5,
          })),
        }
      : series
  ),
});

// metrics-outage: the k8s answers are healthy; the metrics API is
// unreachable. Nothing in the world changes — only the flags do, and
// the servers produce the honest absence.
const metricsOutage = (world: FixtureWorld): FixtureWorld => world;

// api-denied: the reverse outage — the metrics flow, the API server
// refuses the console's identity. Only flags change.
const apiDenied = (world: FixtureWorld): FixtureWorld => world;

const TRANSFORMS: Record<ScenarioName, (world: FixtureWorld) => FixtureWorld> =
  {
    "api-denied": apiDenied,
    crashloop,
    "disk-full": diskFull,
    healthy,
    "metrics-outage": metricsOutage,
    "node-down": nodeDown,
  };

const FLAGS: Record<ScenarioName, ScenarioFlags> = {
  "api-denied": { ...healthyFlags, kubernetesDown: true },
  crashloop: healthyFlags,
  "disk-full": healthyFlags,
  healthy: healthyFlags,
  "metrics-outage": { ...healthyFlags, metricsDown: true },
  "node-down": healthyFlags,
};

// The world in one named scenario, plus the flags its servers read.
export const scenarioWorld = (
  name: ScenarioName
): { readonly flags: ScenarioFlags; readonly world: FixtureWorld } => ({
  flags: FLAGS[name],
  world: TRANSFORMS[name](fixtureWorld()),
});

export const scenarioNames = (): readonly ScenarioName[] => [
  "api-denied",
  "crashloop",
  "disk-full",
  "healthy",
  "metrics-outage",
  "node-down",
];
