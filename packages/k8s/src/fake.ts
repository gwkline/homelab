import type { Machine } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import { Effect, Layer, Stream } from "effect";

import { KubernetesError } from "./errors.ts";
import type { NodeEvent, PodEvent, ResourceEvent } from "./errors.ts";
import { Kubernetes } from "./kubernetes.ts";
import type { ReconnectHooks } from "./reconnect.ts";
import type { KindSpec } from "./registry.ts";

// The fold needs a live transition even from a script that replays
// once: without it a fixture boot would sit in its initial status
// forever and readiness would never pass.
const reportsLive = <A, E>(
  hooks: ReconnectHooks | undefined,
  stream: Stream.Stream<A, E>
): Stream.Stream<A, E> => {
  const onStatus = hooks?.onStatus;
  if (onStatus === undefined) {
    return Stream.concat(stream, Stream.never);
  }
  return Stream.unwrap(
    Effect.andThen(
      onStatus({ _tag: "live" }),
      Effect.succeed(Stream.concat(stream, Stream.never))
    )
  );
};

// A deterministic fixture: five machines — a control plane, a cordoned
// agent draining, a busy one, one that is NotReady with no claim, and a
// builder whose disk is filling — plus pods that include a container in
// a real restart loop and a finished job. Capacities match the metrics
// fixture's load profiles by hand, so usage percentages are believable.
// Every object is exactly the shape the real API produces, so the fold
// and the UI render fixture data the way they render a live cluster.
const fullCapacity = { cores: 32, memoryGiB: 64 };

export const machineFixture = (
  name: string,
  ready: boolean,
  capacities: { cores: number; memoryGiB: number } = fullCapacity
): Machine => ({
  arch: "amd64",
  conditions: [
    {
      lastTransitionTime: ready
        ? "2026-11-01T09:02:00Z"
        : "2026-12-08T22:41:00Z",
      status: ready ? "True" : "Unknown",
      type: "Ready",
    },
    {
      lastTransitionTime: "2026-11-01T09:02:00Z",
      status: "False",
      type: "MemoryPressure",
    },
    {
      lastTransitionTime: "2026-11-01T09:02:00Z",
      status: "False",
      type: "DiskPressure",
    },
    {
      lastTransitionTime: "2026-11-01T09:02:00Z",
      status: "False",
      type: "PIDPressure",
    },
    {
      lastTransitionTime: "2026-11-01T09:02:00Z",
      status: "False",
      type: "NetworkUnavailable",
    },
  ],
  cordoned: false,
  cpuCores: capacities.cores,
  created: "2026-11-01T09:00:00Z",
  internalIp: `10.0.0.${
    { "agent-1": 11, "agent-2": 12, "agent-3": 13, "build-1": 14, server: 10 }[
      name
    ] ?? 15
  }`,
  kernelVersion: "6.8.0-49-generic",
  kubeletVersion: "v1.36.4+k3s1",
  memoryBytes: capacities.memoryGiB * 1_073_741_824,
  name,
  os: "Ubuntu 24.04.1 LTS",
  podCapacity: 110,
  ready,
  roles: name === "server" ? ["control-plane"] : ["agent"],
});

export const podFixture = (
  name: string,
  namespace: string,
  nodeName: string | null,
  phase: PodSummary["phase"],
  waitingReason: string | null,
  restarts: number,
  created: string
): PodSummary => ({
  created,
  name,
  namespace,
  nodeName,
  phase,
  readyContainers: phase === "Running" && waitingReason === null ? 1 : 0,
  restarts,
  totalContainers: 1,
  waitingReason,
});

const initialNodes: readonly NodeEvent[] = [
  {
    type: "SYNC",
    values: [
      machineFixture("server", true),
      machineFixture("agent-1", true, { cores: 16, memoryGiB: 32 }),
      machineFixture("agent-2", true, { cores: 16, memoryGiB: 32 }),
      // NotReady: the alarm state the list must headline.
      machineFixture("agent-3", false, { cores: 8, memoryGiB: 16 }),
      machineFixture("build-1", true, { cores: 16, memoryGiB: 32 }),
    ],
  },
  {
    type: "MODIFIED",
    value: {
      ...machineFixture("agent-1", true, { cores: 16, memoryGiB: 32 }),
      cordoned: true,
    },
  },
];

const initialPods: readonly PodEvent[] = [
  {
    type: "SYNC",
    values: [
      podFixture(
        "panel",
        "agents",
        "server",
        "Running",
        null,
        0,
        "2026-11-02T09:00:00Z"
      ),
      podFixture(
        "knowledge-retrieval",
        "agents",
        "server",
        "Running",
        null,
        2,
        "2026-11-05T09:00:00Z"
      ),
      podFixture(
        "worker-x",
        "sandbox",
        "agent-2",
        "Running",
        null,
        0,
        "2026-12-01T08:00:00Z"
      ),
      // A crash-looping container: the pod phase stays Running, the
      // container waits, and it has actually restarted to get there.
      podFixture(
        "crashy",
        "sandbox",
        "agent-2",
        "Running",
        "CrashLoopBackOff",
        4,
        "2026-12-06T14:00:00Z"
      ),
      // A finished job: a normal state, not a warning.
      podFixture(
        "done-job",
        "sandbox",
        "agent-2",
        "Succeeded",
        null,
        0,
        "2026-12-07T03:00:00Z"
      ),
      podFixture(
        "builder-7",
        "sandbox",
        "build-1",
        "Running",
        null,
        1,
        "2026-12-08T02:00:00Z"
      ),
      podFixture(
        "builder-8",
        "sandbox",
        "build-1",
        "Running",
        null,
        0,
        "2026-12-08T04:00:00Z"
      ),
      podFixture(
        "panel",
        "sandbox",
        null,
        "Pending",
        null,
        0,
        "2026-12-09T04:00:00Z"
      ),
      ...Array.from({ length: 26 }, (_, index) =>
        podFixture(
          `pending-${String(index).padStart(2, "0")}`,
          "sandbox",
          null,
          "Pending",
          null,
          0,
          "2026-12-10T04:00:00Z"
        )
      ),
    ],
  },
];

export const KubernetesFake = Layer.succeed(Kubernetes)(
  Kubernetes.of({
    // The fake replays its script once; a permanent failure is the only
    // status transition it can report. A generic watchKind answers with
    // the same empty-SYNC story, so every registered kind serves here.
    // The fake answers any registered kind with an empty snapshot:
    // its job is the connection story, not the kind's data.
    watchKind: <A>(_spec: KindSpec<A>, hooks?: ReconnectHooks | undefined) =>
      reportsLive<ResourceEvent<A>, never>(
        hooks,
        Stream.succeed<ResourceEvent<A>>({ type: "SYNC", values: [] })
      ),
    watchNodes: (hooks) =>
      reportsLive(hooks, Stream.fromIterable(initialNodes)),
    watchPods: (hooks) => reportsLive(hooks, Stream.fromIterable(initialPods)),
  })
);

// A permission-denied fixture keeps the RPC connection open and reports
// the pod watch refusal, matching Kubernetes RBAC failure semantics.
export const KubernetesPodsDenied = Layer.succeed(Kubernetes)(
  Kubernetes.of({
    watchKind: <A>(_spec: KindSpec<A>, hooks?: ReconnectHooks | undefined) =>
      reportsLive<ResourceEvent<A>, never>(
        hooks,
        Stream.succeed<ResourceEvent<A>>({ type: "SYNC", values: [] })
      ),
    watchNodes: (hooks) =>
      reportsLive(hooks, Stream.fromIterable(initialNodes)),
    watchPods: (hooks) =>
      Stream.unwrap(
        Effect.as(
          hooks?.onStatus?.({
            _tag: "permanent",
            reason: "fixture: pods access denied",
          }) ?? Effect.void,
          Stream.never
        )
      ),
  })
);

// The degraded boundary: the API server is unreachable, so the UI's
// offline state can be tested without taking a cluster away.
export const KubernetesDown = Layer.succeed(Kubernetes)(
  Kubernetes.of({
    watchKind: () =>
      Stream.fail(
        new KubernetesError({
          kind: "watch",
          message: "fixture: api server unreachable",
          status: 0,
        })
      ),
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
