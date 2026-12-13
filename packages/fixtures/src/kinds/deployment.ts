import type { Deployment } from "@homelab/domain/deployment";

// The Deployment objects of the fixture world, projected exactly as the
// console's decoder projects a live object: the real workload names the
// deploy manifests carry, the two complete, one mid-rollout and one
// whose controller has not caught up with the latest spec. Counts the
// API omits on a fresh rollout stay absent, never zero.
export const DEPLOYMENTS: readonly Deployment[] = [
  {
    availableReplicas: 1,
    conditions: [
      {
        message: "Deployment has minimum availability.",
        reason: "MinimumReplicasAvailable",
        status: "True",
        type: "Available",
      },
      {
        message: 'ReplicaSet "console-7d9c8f6b5" has successfully progressed.',
        reason: "NewReplicaSetAvailable",
        status: "True",
        type: "Progressing",
      },
    ],
    created: "2026-11-02T09:00:00Z",
    desiredReplicas: 1,
    generation: 42,
    images: ["ghcr.io/gwkline/homelab/console:latest"],
    name: "console",
    namespace: "agents",
    observedGeneration: 42,
    readyReplicas: 1,
    strategy: "RollingUpdate",
    uid: "deployment-console",
    updatedReplicas: 1,
  },
  {
    availableReplicas: 1,
    conditions: [
      {
        message: "Deployment has minimum availability.",
        reason: "MinimumReplicasAvailable",
        status: "True",
        type: "Available",
      },
      {
        message:
          'ReplicaSet "knowledge-retrieval-6b9d4c8f7" has successfully progressed.',
        reason: "NewReplicaSetAvailable",
        status: "True",
        type: "Progressing",
      },
    ],
    created: "2026-11-05T09:00:00Z",
    desiredReplicas: 1,
    generation: 18,
    images: ["ghcr.io/gwkline/homelab/knowledge:latest"],
    name: "knowledge-retrieval",
    namespace: "agents",
    observedGeneration: 18,
    readyReplicas: 1,
    strategy: "RollingUpdate",
    uid: "deployment-knowledge-retrieval",
    updatedReplicas: 1,
  },
  {
    conditions: [
      {
        message: "Deployment does not have minimum availability.",
        reason: "MinimumReplicasUnavailable",
        status: "False",
        type: "Available",
      },
      {
        message: 'ReplicaSet "knowledge-ingest-5f7c9b6d4" is progressing.',
        reason: "ReplicaSetUpdated",
        status: "True",
        type: "Progressing",
      },
    ],
    created: "2026-11-05T09:05:00Z",
    desiredReplicas: 1,
    generation: 9,
    images: ["ghcr.io/gwkline/homelab/knowledge:latest"],
    name: "knowledge-ingest",
    namespace: "agents",
    observedGeneration: 9,
    strategy: "RollingUpdate",
    uid: "deployment-knowledge-ingest",
    unavailableReplicas: 1,
    updatedReplicas: 1,
  },
  {
    conditions: [
      {
        message: "Deployment does not have minimum availability.",
        reason: "MinimumReplicasUnavailable",
        status: "False",
        type: "Available",
      },
      {
        message:
          'ReplicaSet "knowledge-embedder-7c8d9e0f2" has timed out progressing.',
        reason: "ProgressDeadlineExceeded",
        status: "False",
        type: "Progressing",
      },
    ],
    created: "2026-12-09T00:12:31Z",
    desiredReplicas: 1,
    generation: 3,
    images: ["ghcr.io/gwkline/homelab/knowledge-embedder:latest"],
    name: "knowledge-embedder",
    namespace: "agents",
    observedGeneration: 2,
    strategy: "RollingUpdate",
    uid: "deployment-knowledge-embedder",
    unavailableReplicas: 1,
    updatedReplicas: 1,
  },
];
