export const fullPod = {
  metadata: {
    creationTimestamp: "2026-12-08T09:11:30Z",
    name: "t3code-desktop-0",
    namespace: "agents",
    uid: "pod-uid-1",
    labels: {
      "app.kubernetes.io/name": "console",
      "secret-shaped": "NEVER-ON-WIRE",
    },
    ownerReferences: [
      {
        controller: true,
        kind: "StatefulSet",
        name: "t3code-desktop",
        uid: "owner-uid",
      },
      { kind: "ConfigMap", name: "t3code-config" },
    ],
  },
  spec: {
    containers: [
      {
        image: "ghcr.io/gwkline/homelab/t3code:latest",
        name: "t3code",
        args: ["NEVER-ON-WIRE"],
        env: [{ name: "TOKEN", value: "NEVER-ON-WIRE" }],
        resources: {
          limits: { memory: "24Gi" },
          requests: { cpu: "1", memory: "4Gi" },
        },
      },
      {
        image: "ghcr.io/gwkline/homelab/sidecar:latest",
        name: "sidecar",
        args: ["NEVER-ON-WIRE"],
        env: [{ name: "TOKEN", value: "NEVER-ON-WIRE" }],
      },
    ],
    initContainers: [
      {
        image: "ghcr.io/gwkline/homelab/skills-sync:latest",
        name: "skills-sync",
      },
    ],
    nodeName: "server",
  },
  status: {
    containerStatuses: [
      {
        name: "t3code",
        ready: true,
        restartCount: 2,
        lastState: {
          terminated: {
            exitCode: 1,
            finishedAt: "2026-12-08T09:11:04Z",
            reason: "Error",
            startedAt: "2026-12-08T09:10:30Z",
            message: "NEVER-ON-WIRE",
          },
        },
        state: { running: { startedAt: "2026-12-08T09:12:04Z" } },
      },
      {
        name: "sidecar",
        ready: false,
        restartCount: 4,
        state: {
          waiting: { reason: "CrashLoopBackOff", message: "NEVER-ON-WIRE" },
        },
      },
    ],
    initContainerStatuses: [
      {
        name: "skills-sync",
        ready: false,
        restartCount: 0,
        state: { terminated: { exitCode: 0, reason: "Completed" } },
      },
    ],
    phase: "Running",
    qosClass: "Burstable",
    conditions: [
      {
        type: "PodScheduled",
        status: "True",
        reason: "Scheduled",
        message: "NEVER-ON-WIRE",
      },
    ],
  },
};
