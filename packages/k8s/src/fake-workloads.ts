import type { Deployment } from "@homelab/domain/deployment";
import type { ReplicaSet } from "@homelab/domain/replicaset";
import { Effect, Stream } from "effect";

import type { ResourceEvent } from "./errors.ts";
import type { ReconnectHooks } from "./reconnect.ts";
import type { KindSpec } from "./registry.ts";

const workloadDeployments: readonly Deployment[] = [
  {
    conditions: [
      {
        reason: "MinimumReplicasUnavailable",
        status: "False",
        type: "Available",
      },
      {
        reason: "ProgressDeadlineExceeded",
        status: "False",
        type: "Progressing",
      },
    ],
    created: "2026-12-09T00:12:31Z",
    desiredReplicas: 1,
    generation: 3,
    images: [],
    name: "knowledge-embedder",
    namespace: "agents",
    observedGeneration: 2,
    selector: {
      matchExpressions: [],
      matchLabels: { app: "knowledge-embedder" },
    },
    strategy: "RollingUpdate",
    uid: "fake-deployment-knowledge-embedder",
    unavailableReplicas: 1,
    updatedReplicas: 1,
  },
  {
    conditions: [
      {
        reason: "MinimumReplicasUnavailable",
        status: "False",
        type: "Available",
      },
      { reason: "ReplicaSetUpdated", status: "True", type: "Progressing" },
    ],
    created: "2026-11-05T09:05:00Z",
    desiredReplicas: 1,
    generation: 9,
    images: [],
    name: "knowledge-ingest",
    namespace: "agents",
    observedGeneration: 9,
    selector: {
      matchExpressions: [],
      matchLabels: { app: "knowledge-ingest" },
    },
    strategy: "RollingUpdate",
    uid: "fake-deployment-knowledge-ingest",
    unavailableReplicas: 1,
    updatedReplicas: 1,
  },
];

const workloadReplicaSets: readonly ReplicaSet[] = [
  {
    conditions: [{ status: "True", type: "ReplicaFailure" }],
    created: "2026-12-09T00:12:31Z",
    desiredReplicas: 1,
    images: [],
    name: "knowledge-embedder-7c8d9e0f2",
    namespace: "agents",
    owner: "knowledge-embedder",
    ownerKind: "Deployment",
    ownerUid: "fake-deployment-knowledge-embedder",
    selector: {
      matchExpressions: [],
      matchLabels: { "pod-template-hash": "7c8d9e0f2" },
    },
    uid: "fake-rs-knowledge-embedder-7c8d9e0f2",
  },
  {
    conditions: [],
    created: "2026-11-30T19:05:10Z",
    desiredReplicas: 0,
    images: [],
    name: "knowledge-ingest-4b8d6f5c9",
    namespace: "agents",
    owner: "knowledge-ingest",
    ownerKind: "Deployment",
    ownerUid: "fake-deployment-knowledge-ingest",
    selector: {
      matchExpressions: [],
      matchLabels: { "pod-template-hash": "4b8d6f5c9" },
    },
    uid: "fake-rs-knowledge-ingest-4b8d6f5c9",
  },
];

export { workloadDeployments, workloadReplicaSets };

export const deniedKindWatch = <A>(
  spec: KindSpec<A>,
  denied: "pods" | "services",
  hooks?: ReconnectHooks
) => {
  if (spec.name === denied) {
    return Stream.unwrap(
      Effect.as(
        hooks?.onStatus?.({
          _tag: "permanent",
          reason: `fixture: ${denied} access denied`,
        }) ?? Effect.void,
        Stream.never
      )
    );
  }
  let values: readonly unknown[] = [];
  if (spec.name === "deployments") {
    values = workloadDeployments;
  }
  if (spec.name === "replicasets") {
    values = workloadReplicaSets;
  }
  return Stream.unwrap(
    Effect.as(
      hooks?.onStatus?.({ _tag: "live" }) ?? Effect.void,
      Stream.concat(
        Stream.succeed<ResourceEvent<A>>({
          type: "SYNC",
          // slop: the registered kind name and fixture collection share the same generic row.
          values: values as readonly A[],
        }),
        Stream.never
      )
    )
  );
};
