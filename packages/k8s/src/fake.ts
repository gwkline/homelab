// slop: shared fixture keeps synthetic cluster feeds together
import { Effect, Layer, Stream } from "effect";

import { KubernetesError } from "./errors.ts";
import type { NodeEvent, PodEvent, ResourceEvent } from "./errors.ts";
import { eventFixtures } from "./fake-events.ts";
import {
  initialNamespaces,
  machineFixture as makeMachineFixture,
} from "./fake-namespaces.ts";
import { podFixture } from "./fake-pod.ts";
import { selectorPod, serviceFixture } from "./fake-services.ts";
import { workloadDeployments, workloadReplicaSets } from "./fake-workloads.ts";
import { Kubernetes } from "./kubernetes.ts";
import type { ReconnectHooks } from "./reconnect.ts";
import type { KindSpec } from "./registry.ts";

export { machineFixture } from "./fake-namespaces.ts";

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
const initialNodes: readonly NodeEvent[] = [
  {
    type: "SYNC",
    values: [
      makeMachineFixture("server", true),
      makeMachineFixture("agent-1", true, { cores: 16, memoryGiB: 32 }),
      makeMachineFixture("agent-2", true, { cores: 16, memoryGiB: 32 }),
      // NotReady: the alarm state the list must headline.
      makeMachineFixture("agent-3", false, { cores: 8, memoryGiB: 16 }),
      makeMachineFixture("build-1", true, { cores: 16, memoryGiB: 32 }),
    ],
  },
  {
    type: "MODIFIED",
    value: {
      ...makeMachineFixture("agent-1", true, { cores: 16, memoryGiB: 32 }),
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
        "2026-12-06T14:00:00Z",
        {
          exitCode: 1,
          finishedAt: "2026-12-06T14:03:11Z",
          reason: "Error",
          startedAt: "2026-12-06T14:00:01Z",
        }
      ),
      podFixture(
        "recovered",
        "sandbox",
        "agent-2",
        "Running",
        null,
        1,
        "2026-12-07T03:00:00Z",
        {
          exitCode: 137,
          finishedAt: "2026-12-07T03:02:03Z",
          reason: "OOMKilled",
          startedAt: "2026-12-07T03:00:01Z",
        }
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
    podLogs: (input) => {
      // slop: typed fake boundary receives the narrower test request shape.
      const options = input as {
        readonly follow?: boolean;
        readonly previous?: boolean;
        readonly tailLines?: number;
      };
      if (options.previous === true) {
        return Stream.fail(
          new KubernetesError({
            kind: "watch",
            message: "fixture: previous container log is unavailable",
            status: 404,
          })
        );
      }
      const count = Math.min(Math.max(options.tailLines ?? 50, 1), 200);
      const lines = Stream.fromIterable(
        Array.from({ length: count }, (_, index) => ({
          // slop: fixed fixture timestamps avoid wall-clock nondeterminism.
          at: Date.parse("2026-12-01T00:00:00.000Z") + index * 1000,
          labels: {},
          line: `synthetic container message ${index + 1}`,
        }))
      );
      return options.follow === true
        ? Stream.concat(lines, Stream.never)
        : lines;
    },
    watchKind: <A>(spec: KindSpec<A>, hooks?: ReconnectHooks | undefined) => {
      let values: readonly unknown[] = [];
      if (spec.name === "namespaces") {
        values = initialNamespaces;
      } else if (spec.name === "services") {
        values = serviceFixture;
      } else if (spec.name === "pods") {
        values = [selectorPod];
      } else if (spec.name === "deployments") {
        values = workloadDeployments;
      } else if (spec.name === "replicasets") {
        values = workloadReplicaSets;
      } else if (spec.name === "events") {
        values = eventFixtures;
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
const valuesForKind = (name: string): readonly unknown[] => {
  if (name === "events") {
    return eventFixtures;
  }
  if (name === "namespaces") {
    return initialNamespaces;
  }
  if (name === "services") {
    return serviceFixture;
  }
  if (name === "pods") {
    return [selectorPod];
  }
  if (name === "deployments") {
    return workloadDeployments;
  }
  if (name === "replicasets") {
    return workloadReplicaSets;
  }
  return [];
};
// Denial fixtures keep RPC open while reporting a permanent RBAC refusal.
const KubernetesDenied = (
  kind: "pods" | "services" | "namespaces" | "events" | "logs"
) =>
  Layer.succeed(Kubernetes)(
    Kubernetes.of({
      podLogs: () =>
        Stream.fail(
          new KubernetesError({
            kind: "watch",
            message: "fixture: pod log access denied",
            status: 403,
          })
        ),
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
              Stream.succeed<ResourceEvent<A>>({
                type: "SYNC",
                // slop: fixture selection by registered kind name determines its event type
                values: valuesForKind(spec.name) as readonly A[],
              })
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
export const KubernetesNamespacesDenied = KubernetesDenied("namespaces");
export const KubernetesEventsDenied = KubernetesDenied("events");
export const KubernetesLogsDenied = KubernetesDenied("logs");
// The degraded boundary: the API server is unreachable, so the UI's
// offline state can be tested without taking a cluster away.
export const KubernetesDown = Layer.succeed(Kubernetes)(
  Kubernetes.of({
    podLogs: () =>
      Stream.fail(
        new KubernetesError({
          kind: "watch",
          message: "fixture: api server unreachable",
          status: 0,
        })
      ),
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
