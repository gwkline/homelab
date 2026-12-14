import { PODS } from "../catalog.ts";
import type { FixturePod } from "../types.ts";

// The pod kind's wire objects: the API's own shape for the pods in the
// fixture world, for the fake API server to serve and the decoder to read.
// They are derived from the catalog rather than copied, so a summary and the
// object served for it cannot drift apart as the world changes.

const imageFor = (name: string): string => {
  switch (name) {
    case "knowledge-retrieval": {
      return "ghcr.io/gwkline/homelab/knowledge:latest";
    }
    case "worker-x":
    case "crashy":
    case "done-job": {
      return "ghcr.io/gwkline/homelab/factory/worker:latest";
    }
    case "builder-7":
    case "builder-8": {
      return "ghcr.io/gwkline/homelab/factory/builder:latest";
    }
    default: {
      return `ghcr.io/gwkline/homelab/${name}:latest`;
    }
  }
};

// The controller that would own each pod in the fixture cluster: the agent
// workloads are ReplicaSet-backed, the sandbox ones are Jobs.
const ownerKind = (pod: FixturePod): string =>
  pod.namespace === "sandbox" ? "Job" : "ReplicaSet";

const containerState = (pod: FixturePod) => {
  if (pod.waitingReason !== null) {
    return { waiting: { reason: pod.waitingReason } };
  }
  if (pod.phase === "Succeeded") {
    return { terminated: { exitCode: 0, reason: "Completed" } };
  }
  if (pod.phase === "Running") {
    return { running: {} };
  }
  return {};
};

export const podObject = (pod: FixturePod) => ({
  metadata: {
    creationTimestamp: pod.created,
    name: pod.name,
    namespace: pod.namespace,
    ownerReferences: [
      {
        controller: true,
        kind: ownerKind(pod),
        name: ownerKind(pod) === "Job" ? pod.name : `${pod.name}-6d8f7c9b4`,
        ...(ownerKind(pod) === "Job" ? { uid: `fixture-job-${pod.name}` } : {}),
      },
    ],
  },
  spec: {
    containers: [
      {
        image: imageFor(pod.name),
        name: pod.name,
        resources: {
          limits: { memory: "512Mi" },
          requests: { cpu: "100m", memory: "128Mi" },
        },
      },
    ],
    // A pod the scheduler has not placed has no nodeName; the catalog
    // currently has none, and the spread keeps that absence out of the wire
    // object rather than sending a null a real API never sends.
    ...(pod.nodeName === null ? {} : { nodeName: pod.nodeName }),
  },
  status: {
    containerStatuses: [
      {
        name: pod.name,
        ready: pod.phase === "Running" && pod.waitingReason === null,
        restartCount: pod.restarts,
        state: containerState(pod),
      },
    ],
    phase: pod.phase,
    qosClass: "Burstable",
  },
});

export const POD_OBJECTS = PODS.map(podObject);
