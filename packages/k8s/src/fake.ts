import type { Machine } from "@homelab/domain/machine";
import { Effect, Layer, Stream } from "effect";

import { KubernetesError } from "./errors.ts";
import type { NodeEvent, PodEvent, ResourceEvent } from "./errors.ts";
import { podFixture } from "./fake-pod.ts";
import { selectorPod, serviceFixture } from "./fake-services.ts";
import { Kubernetes } from "./kubernetes.ts";
import type { ReconnectHooks } from "./reconnect.ts";
import type { KindSpec } from "./registry.ts";

// A one-shot fixture still needs a live transition for readiness.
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

// Deterministic cluster observations include ready, draining and unhealthy
// nodes, plus pod restart and completion states matched to the metrics fixture.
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
        "mixed-ready",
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
    // One-shot generic watches replay a SYNC for each registered kind.
    watchKind: <A>(spec: KindSpec<A>, hooks?: ReconnectHooks | undefined) => {
      let values: readonly unknown[] = [];
      if (spec.name === "services") {
        values = serviceFixture;
      } else if (spec.name === "pods") {
        values = [selectorPod];
      }
      return reportsLive<ResourceEvent<A>, never>(
        hooks,
        Stream.succeed<ResourceEvent<A>>({
          type: "SYNC",
          // slop: fixture selection by registered kind name determines its event type
          values: values as readonly A[],
        })
      );
    },
    watchNodes: (hooks) =>
      reportsLive(hooks, Stream.fromIterable(initialNodes)),
    watchPods: (hooks) => reportsLive(hooks, Stream.fromIterable(initialPods)),
  })
);

// Denial fixtures keep RPC open while reporting a permanent RBAC refusal.
const KubernetesDenied = (kind: "pods" | "services") =>
  Layer.succeed(Kubernetes)(
    Kubernetes.of({
      watchKind: <A>(spec: KindSpec<A>, hooks?: ReconnectHooks | undefined) =>
        spec.name === kind
          ? Stream.unwrap(
              Effect.as(
                hooks?.onStatus?.({
                  _tag: "permanent",
                  reason: `fixture: ${kind} access denied`,
                }) ?? Effect.void,
                Stream.never
              )
            )
          : reportsLive<ResourceEvent<A>, never>(
              hooks,
              Stream.succeed<ResourceEvent<A>>({ type: "SYNC", values: [] })
            ),
      watchNodes: (hooks) =>
        reportsLive(hooks, Stream.fromIterable(initialNodes)),
      watchPods: (hooks) =>
        kind === "pods"
          ? Stream.unwrap(
              Effect.as(
                hooks?.onStatus?.({
                  _tag: "permanent",
                  reason: "fixture: pods access denied",
                }) ?? Effect.void,
                Stream.never
              )
            )
          : reportsLive(hooks, Stream.fromIterable(initialPods)),
    })
  );

export const KubernetesPodsDenied = KubernetesDenied("pods");
// The independent Pod source stays live while Service inventory is denied.
export const KubernetesServicesDenied = KubernetesDenied("services");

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
