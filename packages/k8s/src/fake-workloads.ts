import type { Deployment } from "@homelab/domain/deployment";
import type { ReplicaSet } from "@homelab/domain/replicaset";
import type { StatefulSet } from "@homelab/domain/statefulset";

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
  {
    availableReplicas: 1,
    conditions: [{ status: "True", type: "Available" }],
    created: "2026-11-05T09:00:00Z",
    desiredReplicas: 1,
    generation: 1,
    images: ["fixture/image:latest"],
    name: "knowledge-retrieval",
    namespace: "agents",
    observedGeneration: 1,
    readyReplicas: 1,
    strategy: "RollingUpdate",
    uid: "fake-deployment-knowledge-retrieval",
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

const workloadStatefulSets: readonly StatefulSet[] = [
  {
    availableReplicas: 1,
    containers: [{ image: "fixture/image:latest", name: "main" }],
    created: "2026-12-05T09:00:00Z",
    currentReplicas: 1,
    currentRevision: null,
    name: "hermes",
    namespace: "agents",
    podManagementPolicy: "OrderedReady",
    readyReplicas: 1,
    replicas: 1,
    serviceName: "hermes",
    updateRevision: null,
    updateStrategy: "RollingUpdate",
    updatedReplicas: 1,
  },
  {
    availableReplicas: 1,
    containers: [{ image: "fixture/image:latest", name: "main" }],
    created: "2026-11-05T09:00:00Z",
    currentReplicas: 1,
    currentRevision: null,
    name: "victoriametrics",
    namespace: "agents",
    podManagementPolicy: "OrderedReady",
    readyReplicas: 1,
    replicas: 1,
    serviceName: "victoriametrics",
    updateRevision: null,
    updateStrategy: "RollingUpdate",
    updatedReplicas: 1,
  },
];

export { workloadDeployments, workloadReplicaSets, workloadStatefulSets };
