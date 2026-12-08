import type { Machine } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import { Layer, Stream } from "effect";

import type { NodeEvent, PodEvent } from "./errors.ts";
import { KubernetesError } from "./errors.ts";
import { Kubernetes } from "./kubernetes.ts";

// A deterministic fixture: two machines (one ready, one not), four pods,
// then a live edit — the shape the panel sees against the seeded kind
// cluster, replayable in unit tests and Plays without a cluster.
export const machineFixture = (name: string, ready: boolean): Machine => ({
  arch: "amd64",
  conditions: [
    { status: ready ? "True" : "False", type: "Ready" },
    { status: "False", type: "MemoryPressure" },
  ],
  cordoned: false,
  cpuCores: 32,
  created: "2026-11-01T09:00:00Z",
  internalIp: `10.0.0.${name === "server" ? 10 : 11}`,
  kernelVersion: "6.8.0-49-generic",
  kubeletVersion: "v1.36.4+k3s1",
  memoryBytes: 68_719_476_736,
  name,
  os: "Ubuntu 24.04.1 LTS",
  podCapacity: 110,
  ready,
  roles: name === "server" ? ["control-plane"] : ["agent"],
});

export const podFixture = (
  name: string,
  namespace: string,
  nodeName: string,
  phase: PodSummary["phase"]
): PodSummary => ({
  created: "2026-12-01T08:00:00Z",
  name,
  namespace,
  nodeName,
  phase,
  restarts: 0,
});

// The fake: the seed snapshot, then one edit, matching the real layer's
// snapshot-then-events contract.
export const KubernetesFake = Layer.succeed(Kubernetes)(
  Kubernetes.of({
    watchNodes: Stream.fromIterable([
      { type: "ADDED", value: machineFixture("server", true) },
      { type: "ADDED", value: machineFixture("agent-1", true) },
      {
        type: "MODIFIED",
        value: { ...machineFixture("agent-1", true), cordoned: true },
      },
    ] satisfies readonly NodeEvent[]),
    watchPods: Stream.fromIterable([
      {
        type: "ADDED",
        value: podFixture("panel", "agents", "server", "Running"),
      },
      {
        type: "ADDED",
        value: podFixture("knowledge", "agents", "server", "Running"),
      },
      {
        type: "ADDED",
        value: podFixture("worker-x", "sandbox", "agent-1", "Running"),
      },
      {
        type: "ADDED",
        value: podFixture("crashy", "sandbox", "agent-1", "CrashLoopBackOff"),
      },
    ] satisfies readonly PodEvent[]),
  })
);

// The degraded fake: the boundary is unreachable, so the UI's offline
// state can be tested without taking a cluster away.
export const KubernetesDown = Layer.succeed(Kubernetes)(
  Kubernetes.of({
    watchNodes: Stream.fail(
      new KubernetesError({
        kind: "watch",
        message: "fixture: api server unreachable",
        status: 0,
      })
    ),
    watchPods: Stream.fail(
      new KubernetesError({
        kind: "watch",
        message: "fixture: api server unreachable",
        status: 0,
      })
    ),
  })
);
