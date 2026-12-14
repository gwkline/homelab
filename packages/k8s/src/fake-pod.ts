import type { Pod, PodSummary } from "@homelab/domain/pod";

const ownersOf = (name: string): Pod["owners"] => {
  if (name === "crashy" || name === "mixed-ready") {
    return [
      {
        controller: true,
        kind: "Job",
        name: "crashy",
        uid: "sandbox-crashy-job",
      },
    ];
  }
  if (name === "nightly-run-42-pod") {
    return [
      {
        controller: true,
        kind: "Job",
        name: "nightly-run-42",
        uid: "fixture-job-42",
      },
    ];
  }
  return [];
};

export const podFixture = (
  name: string,
  namespace: string,
  nodeName: string | null,
  phase: PodSummary["phase"],
  waitingReason: string | null,
  restarts: number,
  created: string,
  previousTermination: Pod["containers"][number]["previousTermination"] = null
): Pod => {
  const scheduled = nodeName !== null;
  let ready: boolean | null = null;
  let state: Pod["containers"][number]["state"] = null;
  if (scheduled) {
    ready =
      name !== "mixed-ready" && phase === "Running" && waitingReason === null;
  }
  if (scheduled && waitingReason !== null) {
    state = { _tag: "Waiting", reason: waitingReason };
  } else if (scheduled && phase === "Running") {
    state = { _tag: "Running", startedAt: created };
  }

  const main = {
    image: "fixture/image:latest",
    name: "main",
    previousTermination,
    ready,
    resources: {
      limits: { cpuCores: null, memoryBytes: null },
      requests: { cpuCores: null, memoryBytes: null },
    },
    restarts: scheduled ? restarts : null,
    state,
  };
  const sidecar = {
    image: "fixture/sidecar:latest",
    name: "sidecar",
    previousTermination: null,
    ready: true,
    resources: {
      limits: { cpuCores: null, memoryBytes: null },
      requests: { cpuCores: null, memoryBytes: null },
    },
    restarts: 0,
    state: { _tag: "Running" as const, startedAt: created },
  };

  return {
    conditions: scheduled
      ? []
      : [
          {
            lastTransitionTime: created,
            reason: "Unschedulable",
            status: "False",
            type: "PodScheduled",
          },
        ],
    containers: name === "mixed-ready" ? [main, sidecar] : [main],
    created,
    initContainers: [],
    labels: { "app.kubernetes.io/name": name },
    name,
    namespace,
    nodeName,
    owners: ownersOf(name),
    phase,
    qosClass: null,
    uid: `${namespace}-${name}-uid`,
  };
};
