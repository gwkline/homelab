import type { ReplicaSet } from "@homelab/domain/replicaset";

// The ReplicaSets behind the fixture world's Deployments, projected exactly
// as the console's decoder projects a live revision: the real workload names
// the deploy manifests carry, one healthy revision per Deployment, an
// in-flight knowledge-ingest revision, its superseded predecessor, and a
// failed revision. Counters the API omits on a fresh or scaled-down set stay
// absent, never zero.
export const REPLICASETS: readonly ReplicaSet[] = [
  {
    availableReplicas: 1,
    conditions: [],
    created: "2026-11-02T09:00:00Z",
    desiredReplicas: 1,
    fullyLabeledReplicas: 1,
    images: ["ghcr.io/gwkline/homelab/console:latest"],
    name: "console-7d9c8f6b5",
    namespace: "agents",
    owner: "console",
    ownerKind: "Deployment",
    ownerUid: "deployment-console",
    readyReplicas: 1,
    selector: {
      matchExpressions: [],
      matchLabels: { app: "console", "pod-template-hash": "7d9c8f6b5" },
    },
    uid: "rs-console-7d9c8f6b5",
  },
  {
    availableReplicas: 1,
    conditions: [],
    created: "2026-11-05T09:00:00Z",
    desiredReplicas: 1,
    fullyLabeledReplicas: 1,
    images: ["ghcr.io/gwkline/homelab/knowledge:latest"],
    name: "knowledge-retrieval-6b9d4c8f7",
    namespace: "agents",
    owner: "knowledge-retrieval",
    ownerKind: "Deployment",
    ownerUid: "deployment-knowledge-retrieval",
    readyReplicas: 1,
    selector: {
      matchExpressions: [],
      matchLabels: {
        app: "knowledge-retrieval",
        "pod-template-hash": "6b9d4c8f7",
      },
    },
    uid: "rs-knowledge-retrieval-6b9d4c8f7",
  },
  {
    // The revision the in-flight knowledge-ingest rollout just created: the
    // desired count is written, but no pod is ready yet, so the API omits
    // every status counter.
    conditions: [],
    created: "2026-11-05T09:05:00Z",
    desiredReplicas: 1,
    images: ["ghcr.io/gwkline/homelab/knowledge:latest"],
    name: "knowledge-ingest-5c9f6b8d7",
    namespace: "agents",
    owner: "knowledge-ingest",
    ownerKind: "Deployment",
    ownerUid: "deployment-knowledge-ingest",
    selector: {
      matchExpressions: [],
      matchLabels: {
        app: "knowledge-ingest",
        "pod-template-hash": "5c9f6b8d7",
      },
    },
    uid: "rs-knowledge-ingest-5c9f6b8d7",
  },
  {
    // The superseded revision, kept at zero by its Deployment.
    conditions: [],
    created: "2026-11-30T19:05:10Z",
    desiredReplicas: 0,
    images: ["ghcr.io/gwkline/homelab/knowledge:latest"],
    name: "knowledge-ingest-4b8d6f5c9",
    namespace: "agents",
    owner: "knowledge-ingest",
    ownerKind: "Deployment",
    ownerUid: "deployment-knowledge-ingest",
    selector: {
      matchExpressions: [],
      matchLabels: {
        app: "knowledge-ingest",
        "pod-template-hash": "4b8d6f5c9",
      },
    },
    uid: "rs-knowledge-ingest-4b8d6f5c9",
  },
  {
    // A revision whose pods could not be created: ReplicaFailure is the only
    // condition Kubernetes defines for a ReplicaSet, and no ready count is
    // reported.
    conditions: [{ status: "True", type: "ReplicaFailure" }],
    created: "2026-12-09T00:12:31Z",
    desiredReplicas: 1,
    images: ["ghcr.io/gwkline/homelab/knowledge-embedder:latest"],
    name: "knowledge-embedder-7c8d9e0f2",
    namespace: "agents",
    owner: "knowledge-embedder",
    ownerKind: "Deployment",
    ownerUid: "deployment-knowledge-embedder",
    selector: {
      matchExpressions: [],
      matchLabels: {
        app: "knowledge-embedder",
        "pod-template-hash": "7c8d9e0f2",
      },
    },
    uid: "rs-knowledge-embedder-7c8d9e0f2",
  },
];
