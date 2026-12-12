import type { StatefulSet } from "@homelab/domain/statefulset";

// The StatefulSets the fixture world runs. Names, services and container
// images mirror deploy/*/base/statefulset.yaml so the same workloads appear
// in fixture mode and against the real cluster; the statuses and revision
// names are the steady-state values a ready controller reports.
export const STATEFULSETS: readonly StatefulSet[] = [
  {
    availableReplicas: 1,
    containers: [
      {
        image: "ghcr.io/gwkline/homelab/hermes:latest",
        name: "skills-sync",
      },
      {
        image: "ghcr.io/gwkline/homelab/hermes:latest",
        name: "hermes",
      },
    ],
    created: "2026-11-18T04:12:31Z",
    currentReplicas: 1,
    currentRevision: "hermes-6b9f8c7d5",
    name: "hermes",
    namespace: "agents",
    podManagementPolicy: "OrderedReady",
    readyReplicas: 1,
    replicas: 1,
    serviceName: "hermes-headless",
    updateRevision: "hermes-6b9f8c7d5",
    updateStrategy: "RollingUpdate",
    updatedReplicas: 1,
  },
  {
    availableReplicas: 1,
    containers: [
      {
        image: "ghcr.io/gwkline/homelab/t3code:latest",
        name: "skills-sync",
      },
      {
        image: "ghcr.io/gwkline/homelab/t3code:latest",
        name: "t3code",
      },
    ],
    created: "2026-11-20T19:41:08Z",
    currentReplicas: 1,
    currentRevision: "t3code-6c7d8e9f0",
    name: "t3code",
    namespace: "agents",
    podManagementPolicy: "OrderedReady",
    readyReplicas: 1,
    replicas: 1,
    serviceName: "t3code-headless",
    updateRevision: "t3code-6c7d8e9f0",
    updateStrategy: "RollingUpdate",
    updatedReplicas: 1,
  },
  {
    availableReplicas: 1,
    containers: [
      {
        image:
          "dbeaver/cloudbeaver:26.2.4@sha256:1b9e645bbbf44d5f8aefa4fca740311e438bc9255ecec2c8be2244744d5f603c",
        name: "cloudbeaver",
      },
    ],
    created: "2026-11-22T10:07:44Z",
    currentReplicas: 1,
    currentRevision: "cloudbeaver-5b6c7d8e9",
    name: "cloudbeaver",
    namespace: "agents",
    podManagementPolicy: "OrderedReady",
    readyReplicas: 1,
    replicas: 1,
    serviceName: "cloudbeaver-headless",
    updateRevision: "cloudbeaver-5b6c7d8e9",
    updateStrategy: "RollingUpdate",
    updatedReplicas: 1,
  },
  {
    availableReplicas: 1,
    containers: [
      {
        image:
          "grafana/loki:3.7.10@sha256:b43c257ccfc925d4a50b8717cac61a3b51df8c48d01847936057e5c4075a24a7",
        name: "loki",
      },
    ],
    created: "2026-11-23T06:38:19Z",
    currentReplicas: 1,
    currentRevision: "loki-7c8d9e0f1",
    name: "loki",
    namespace: "agents",
    podManagementPolicy: "OrderedReady",
    readyReplicas: 1,
    replicas: 1,
    serviceName: "loki-headless",
    updateRevision: "loki-7c8d9e0f1",
    updateStrategy: "RollingUpdate",
    updatedReplicas: 1,
  },
  {
    availableReplicas: 1,
    containers: [
      {
        image:
          "victoriametrics/victoria-metrics:v1.156.0@sha256:da8a90ac0912f16589be2b96a6441a2fca4bca415c83783d972d92e3b5b66970",
        name: "victoriametrics",
      },
    ],
    created: "2026-11-23T07:02:55Z",
    currentReplicas: 1,
    currentRevision: "victoriametrics-8d9e0f1a2",
    name: "victoriametrics",
    namespace: "agents",
    podManagementPolicy: "OrderedReady",
    readyReplicas: 1,
    replicas: 1,
    serviceName: "victoriametrics",
    updateRevision: "victoriametrics-8d9e0f1a2",
    updateStrategy: "RollingUpdate",
    updatedReplicas: 1,
  },
  {
    availableReplicas: 1,
    containers: [
      {
        image:
          "ghcr.io/usefulsoftwareco/executor-selfhost:1.6.11@sha256:ea8b4d1019cc00c81cb4236d8edc07a12ac75ef465593b89ae652c0800cd33c1",
        name: "executor",
      },
    ],
    created: "2026-11-24T12:29:03Z",
    currentReplicas: 1,
    currentRevision: "executor-9e0f1a2b3",
    name: "executor",
    namespace: "agents",
    podManagementPolicy: "OrderedReady",
    readyReplicas: 1,
    replicas: 1,
    serviceName: "executor",
    updateRevision: "executor-9e0f1a2b3",
    updateStrategy: "RollingUpdate",
    updatedReplicas: 1,
  },
];
