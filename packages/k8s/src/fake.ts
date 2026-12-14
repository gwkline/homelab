// slop: shared fixture keeps synthetic cluster feeds together
import { Effect, Layer, Stream } from "effect";

import { KubernetesError } from "./errors.ts";
import type { ResourceEvent } from "./errors.ts";
import { fakeCronJobs, fakeJobs } from "./fake-batch.ts";
import { eventFixtures } from "./fake-events.ts";
import { initialNodes } from "./fake-initial.ts";
import { initialNamespaces } from "./fake-namespaces.ts";
import { initialPods } from "./fake-pods.ts";
import {
  ingressFixture,
  serviceFixture,
  serviceSelectorPods,
} from "./fake-services.ts";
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
      } else if (spec.name === "ingresses") {
        values = ingressFixture;
      } else if (spec.name === "pods") {
        values = serviceSelectorPods;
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
  if (name === "ingresses") {
    return ingressFixture;
  }
  if (name === "pods") {
    return serviceSelectorPods;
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
  kind:
    | "pods"
    | "services"
    | "namespaces"
    | "events"
    | "ingresses"
    | "logs"
    | "jobs"
    | "cronjobs"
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
export const KubernetesIngressesDenied = KubernetesDenied("ingresses");
export const KubernetesJobsDenied = KubernetesDenied("jobs");
export const KubernetesCronJobsDenied = KubernetesDenied("cronjobs");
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
