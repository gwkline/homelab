// One wire object per Kubernetes kind, each the shape the API server sends
// for that kind and nothing more. They are deliberately plain: this suite's
// contract is the path and the decoder, while the fixture world's richer
// objects belong to its own tests. A kind that changes its wire contract
// fails here at the socket before a page ever reads it.

export const CRONJOB = {
  metadata: {
    creationTimestamp: "2026-12-01T00:00:00Z",
    name: "factory-orchestrator",
    namespace: "sandbox",
  },
  spec: {
    jobTemplate: {
      spec: {
        template: {
          spec: {
            containers: [
              { image: "orchestrator:latest", name: "orchestrator" },
            ],
            restartPolicy: "Never",
          },
        },
      },
    },
    schedule: "*/10 * * * *",
  },
};

export const DAEMONSET = {
  metadata: {
    creationTimestamp: "2026-12-01T00:00:00Z",
    generation: 1,
    name: "kube-proxy",
    namespace: "kube-system",
  },
  spec: {
    selector: { matchLabels: { "k8s-app": "kube-proxy" } },
    template: {
      spec: {
        containers: [{ image: "kube-proxy:v1.36.4", name: "kube-proxy" }],
      },
    },
    updateStrategy: { type: "RollingUpdate" },
  },
};

export const DEPLOYMENT = {
  metadata: {
    creationTimestamp: "2026-12-01T00:00:00Z",
    generation: 2,
    name: "console",
    namespace: "agents",
  },
  spec: {
    replicas: 2,
    template: { spec: { containers: [{ image: "console:latest" }] } },
  },
};

export const EVENT = {
  involvedObject: { kind: "Pod", name: "worker-x", namespace: "sandbox" },
  message: "Started container worker",
  metadata: {
    creationTimestamp: "2026-12-01T00:00:00Z",
    name: "worker-x.1823a1b2",
    namespace: "sandbox",
  },
  reason: "Started",
  type: "Normal",
};

export const INGRESS = {
  metadata: {
    annotations: { "tailscale.com/tags": "tag:k8s-operator" },
    creationTimestamp: "2026-12-01T00:00:00Z",
    name: "console",
    namespace: "agents",
  },
  spec: {
    ingressClassName: "tailscale",
    rules: [
      {
        host: "console",
        http: {
          paths: [
            {
              backend: {
                service: { name: "console-http", port: { number: 8788 } },
              },
              path: "/",
              pathType: "Prefix",
            },
          ],
        },
      },
    ],
  },
  status: {
    loadBalancer: { ingress: [{ hostname: "console.tailnet.example" }] },
  },
};

export const JOB = {
  metadata: {
    creationTimestamp: "2026-12-01T00:00:00Z",
    name: "factory-worker",
    namespace: "sandbox",
  },
  spec: {
    template: { spec: { containers: [{ image: "worker:latest" }] } },
  },
};

export const NAMESPACE = {
  metadata: { creationTimestamp: "2026-12-01T00:00:00Z", name: "sandbox" },
  status: { phase: "Active" },
};

export const NETWORKPOLICY = {
  metadata: {
    creationTimestamp: "2026-12-01T00:00:00Z",
    name: "default-deny-ingress",
    namespace: "agents",
  },
  spec: { ingress: [], podSelector: {}, policyTypes: ["Ingress"] },
};

export const NODE = {
  metadata: { creationTimestamp: "2026-12-01T00:00:00Z", name: "agent-1" },
  spec: {},
  status: {
    nodeInfo: {
      architecture: "amd64",
      containerRuntimeVersion: "containerd://2.1.5-k3s1",
      kernelVersion: "6.8.0-49-generic",
      kubeProxyVersion: "v1.36.4+k3s1",
      kubeletVersion: "v1.36.4+k3s1",
      operatingSystem: "linux",
      osImage: "Ubuntu 24.04.1 LTS",
    },
  },
};

export const POD = {
  metadata: {
    creationTimestamp: "2026-12-01T00:00:00Z",
    name: "worker-x",
    namespace: "sandbox",
  },
  spec: { containers: [{ image: "busybox:1.36", name: "worker" }] },
  status: {
    containerStatuses: [
      {
        name: "worker",
        ready: true,
        restartCount: 0,
        state: { running: { startedAt: "2026-12-01T00:00:01Z" } },
      },
    ],
    phase: "Running",
    qosClass: "Burstable",
  },
};

export const PV = {
  metadata: {
    creationTimestamp: "2026-12-01T00:00:00Z",
    name: "pvc-hermes-data",
  },
  spec: {
    accessModes: ["ReadWriteOnce"],
    capacity: { storage: "1Gi" },
  },
  status: { phase: "Bound" },
};

export const PVC = {
  metadata: {
    creationTimestamp: "2026-12-01T00:00:00Z",
    name: "hermes-data",
    namespace: "agents",
  },
  spec: {
    accessModes: ["ReadWriteOnce"],
    resources: { requests: { storage: "1Gi" } },
  },
};

export const REPLICASET = {
  metadata: {
    creationTimestamp: "2026-12-01T00:00:00Z",
    name: "console-7d9c8f6b5",
    namespace: "agents",
  },
  spec: {
    selector: { matchLabels: { app: "console" } },
    template: { spec: { containers: [{ image: "console:latest" }] } },
  },
};

export const SERVICE = {
  metadata: {
    creationTimestamp: "2026-12-01T00:00:00Z",
    name: "console-http",
    namespace: "agents",
  },
  spec: {
    ports: [{ name: "http", port: 3000, targetPort: "http" }],
    selector: { app: "console" },
    type: "ClusterIP",
  },
};

export const STATEFULSET = {
  metadata: {
    creationTimestamp: "2026-12-01T00:00:00Z",
    name: "hermes",
    namespace: "agents",
  },
  spec: {
    replicas: 1,
    serviceName: "hermes-headless",
    template: {
      spec: { containers: [{ image: "hermes:latest", name: "hermes" }] },
    },
  },
};
