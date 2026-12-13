import type { DaemonSet } from "@homelab/domain/daemonset";

// The DaemonSets the cluster actually runs: the k3s-shipped kube-proxy on
// every node, and the node metrics agent its load series stand in for.
// Both carry real names and honest counters — one healthy, one mid-update
// with a node unavailable — so lists and details read like the cluster.
export const DAEMONSETS: readonly DaemonSet[] = [
  {
    metadata: {
      creationTimestamp: "2026-10-07T18:18:41Z",
      generation: 3,
      labels: { "k8s-app": "kube-proxy" },
      name: "kube-proxy",
      namespace: "kube-system",
      resourceVersion: "4821",
      uid: "b7c1f2a4-3d5e-4f6a-8b9c-1a2b3c4d5e6f",
    },
    spec: {
      minReadySeconds: 0,
      revisionHistoryLimit: 10,
      selector: { matchLabels: { "k8s-app": "kube-proxy" } },
      template: {
        metadata: { labels: { "k8s-app": "kube-proxy" } },
        spec: {
          containers: [
            { image: "registry.k8s.io/kube-proxy:v1.32.1", name: "kube-proxy" },
          ],
        },
      },
      updateStrategy: {
        rollingUpdate: { maxSurge: 0, maxUnavailable: 1 },
        type: "RollingUpdate",
      },
    },
    status: {
      collisionCount: 0,
      currentNumberScheduled: 5,
      desiredNumberScheduled: 5,
      numberAvailable: 5,
      numberMisscheduled: 0,
      numberReady: 5,
      numberUnavailable: 0,
      observedGeneration: 3,
      updatedNumberScheduled: 5,
    },
  },
  {
    metadata: {
      creationTimestamp: "2026-10-07T18:19:02Z",
      generation: 7,
      labels: { app: "node-exporter" },
      name: "node-exporter",
      namespace: "kube-system",
      resourceVersion: "5160",
      uid: "c4d2e6b8-5f7a-4193-9d1e-2b3c4d5e6f70",
    },
    spec: {
      minReadySeconds: 10,
      revisionHistoryLimit: 3,
      selector: { matchLabels: { app: "node-exporter" } },
      template: {
        metadata: { labels: { app: "node-exporter" } },
        spec: {
          containers: [
            {
              image: "quay.io/prometheus/node-exporter:v1.8.2",
              name: "node-exporter",
            },
          ],
        },
      },
      // OnDelete leaves each replacement to an operator, so this rollout
      // stalls until a node's pod is deleted by hand.
      updateStrategy: { type: "OnDelete" },
    },
    status: {
      currentNumberScheduled: 5,
      desiredNumberScheduled: 5,
      numberAvailable: 4,
      numberMisscheduled: 0,
      numberReady: 4,
      numberUnavailable: 1,
      observedGeneration: 7,
      updatedNumberScheduled: 5,
    },
  },
];
