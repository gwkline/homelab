import { Effect, Layer, Stream } from "effect";

import { KubernetesError } from "./errors.ts";
import type { NodeEvent, ResourceEvent } from "./errors.ts";
import { fakeCronJobs, fakeJobs } from "./fake-batch.ts";
import { eventFixtures } from "./fake-events.ts";
import {
  initialNamespaces,
  machineFixture as makeMachineFixture,
} from "./fake-namespaces.ts";
import { initialPods } from "./fake-pods.ts";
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
export const KubernetesFake = Layer.succeed(Kubernetes)(
  Kubernetes.of({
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
      } else if (spec.name === "jobs") {
        values = fakeJobs;
      } else if (spec.name === "cronjobs") {
        values = fakeCronJobs;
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
  if (name === "jobs") {
    return fakeJobs;
  }
  if (name === "cronjobs") {
    return fakeCronJobs;
  }
  return [];
};
// Denial fixtures keep RPC open while reporting a permanent RBAC refusal.
const KubernetesDenied = (
  kind: "pods" | "services" | "namespaces" | "events" | "jobs" | "cronjobs"
) =>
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
export const KubernetesJobsDenied = KubernetesDenied("jobs");
export const KubernetesCronJobsDenied = KubernetesDenied("cronjobs");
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
