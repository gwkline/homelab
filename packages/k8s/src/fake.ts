import type { Machine } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import { Effect, Layer, Stream } from "effect";

import { KubernetesError } from "./errors.ts";
import type { NodeEvent, PodEvent } from "./errors.ts";
import { Kubernetes } from "./kubernetes.ts";
import type { ReconnectHooks } from "./reconnect.ts";

// The fold needs a live transition even from a script that replays
// once: without it a fixture boot would sit in its initial status
// forever and readiness would never pass.
const reportsLive = <A, E>(
  hooks: ReconnectHooks | undefined,
  stream: Stream.Stream<A, E>
): Stream.Stream<A, E> => {
  const onStatus = hooks?.onStatus;
  if (onStatus === undefined) {
    return stream;
  }
  return Stream.unwrap(
    Effect.andThen(onStatus({ _tag: "live" }), Effect.succeed(stream))
  );
};

// A deterministic fixture: two machines (one ready, one cordoned mid-run),
// five pods including one whose container is stuck in a restart loop —
// every object is exactly the shape the real API produces, so the fold and
// the UI render fixture data the same way they render a live cluster.
export const machineFixture = (name: string, ready: boolean): Machine => ({
  arch: "amd64",
  conditions: [
    { status: ready ? "True" : "False", type: "Ready" },
    { status: "False", type: "MemoryPressure" },
  ],
  cordoned: false,
  cpuCores: 32,
  created: "2026-11-01T09:00:00Z",
  internalIp: name === "server" ? "10.0.0.10" : "10.0.0.11",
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
  phase: PodSummary["phase"],
  waitingReason: string | null
): PodSummary => ({
  created: "2026-12-01T08:00:00Z",
  name,
  namespace,
  nodeName,
  phase,
  restarts: 0,
  waitingReason,
});

const initialNodes: readonly NodeEvent[] = [
  {
    type: "SYNC",
    values: [machineFixture("server", true), machineFixture("agent-1", true)],
  },
  {
    type: "MODIFIED",
    value: { ...machineFixture("agent-1", true), cordoned: true },
  },
];

const initialPods: readonly PodEvent[] = [
  {
    type: "SYNC",
    values: [
      podFixture("panel", "agents", "server", "Running", null),
      podFixture("knowledge-retrieval", "agents", "server", "Running", null),
      podFixture("worker-x", "sandbox", "agent-1", "Running", null),
      // A crash-looping container: the pod phase stays Running while the
      // container waits; the reason is the headline.
      podFixture("crashy", "sandbox", "agent-1", "Running", "CrashLoopBackOff"),
      podFixture("done-job", "sandbox", "agent-1", "Succeeded", null),
    ],
  },
];

export const KubernetesFake = Layer.succeed(Kubernetes)(
  Kubernetes.of({
    // The fake replays its script once; a permanent failure is the only
    // status transition it can report.
    watchNodes: (hooks) =>
      reportsLive(hooks, Stream.fromIterable(initialNodes)),
    watchPods: (hooks) => reportsLive(hooks, Stream.fromIterable(initialPods)),
  })
);

// The degraded boundary: the API server is unreachable, so the UI's
// offline state can be tested without taking a cluster away.
export const KubernetesDown = Layer.succeed(Kubernetes)(
  Kubernetes.of({
    watchNodes: () =>
      Stream.fail(
        new KubernetesError({
          kind: "watch",
          message: "fixture: api server unreachable",
          status: 0,
        })
      ),
    watchPods: () =>
      Stream.fail(
        new KubernetesError({
          kind: "watch",
          message: "fixture: api server unreachable",
          status: 0,
        })
      ),
  })
);
