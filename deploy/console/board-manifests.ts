import { agents, consoleListener } from "../../apps/console-board/listeners.ts";

const name = "console-board";
const metadata = { name, namespace: "agents" };
const labels = { app: name };
const podSelector = { matchLabels: labels };
const clients = [consoleListener, ...agents];
const peer = (app: string, namespace: string) => ({
  namespaceSelector: {
    matchLabels: { "kubernetes.io/metadata.name": namespace },
  },
  podSelector: { matchLabels: { app } },
});
const ports = (port: number) => [{ port, protocol: "TCP" }] as const;

// A listener identifies exactly one workload. Keep port selectors paired
// with their source namespace and pod selector in the same ingress rule.
export const boardManifests = [
  {
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata,
    spec: {
      accessModes: ["ReadWriteOnce"],
      resources: { requests: { storage: "5Gi" } },
    },
  },
  {
    apiVersion: "v1",
    kind: "Service",
    metadata,
    spec: {
      ports: clients.map(({ port }) => ({
        name: `http-${port}`,
        port,
        targetPort: port,
      })),
      selector: labels,
    },
  },
  {
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata,
    spec: {
      egress: [],
      ingress: clients.map(({ app, namespace, port }) => ({
        from: [peer(app, namespace)],
        ports: ports(port),
      })),
      podSelector,
      policyTypes: ["Ingress", "Egress"],
    },
  },
  ...agents.map(
    ({ app, namespace, port }) =>
      ({
        apiVersion: "networking.k8s.io/v1",
        kind: "NetworkPolicy",
        metadata: { name: `${app}-to-board`, namespace },
        spec: {
          egress: [{ ports: ports(port), to: [peer(name, "agents")] }],
          podSelector: { matchLabels: { app } },
          policyTypes: ["Egress"],
        },
      }) as const
  ),
  {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata,
    spec: {
      replicas: 1,
      selector: podSelector,
      strategy: { type: "Recreate" },
      template: {
        metadata: { labels },
        spec: {
          // The local-path claim binds for good to the node that runs the
          // first pod. Prefer the control-plane node, the one that is
          // always on, without making any other node ineligible.
          affinity: {
            nodeAffinity: {
              preferredDuringSchedulingIgnoredDuringExecution: [
                {
                  preference: {
                    matchExpressions: [
                      {
                        key: "node-role.kubernetes.io/control-plane",
                        operator: "Exists",
                      },
                    ],
                  },
                  weight: 100,
                },
              ],
            },
          },
          automountServiceAccountToken: false,
          containers: [
            {
              image: "ghcr.io/gwkline/homelab/console-board:latest",
              name,
              readinessProbe: { tcpSocket: { port: consoleListener.port } },
              resources: {
                limits: { memory: "512Mi" },
                requests: { cpu: "50m", memory: "128Mi" },
              },
              securityContext: {
                allowPrivilegeEscalation: false,
                capabilities: { drop: ["ALL"] },
                readOnlyRootFilesystem: true,
              },
              volumeMounts: [{ mountPath: "/data", name: "data" }],
            },
          ],
          securityContext: {
            fsGroup: 1000,
            runAsNonRoot: true,
            runAsUser: 1000,
            seccompProfile: { type: "RuntimeDefault" },
          },
          volumes: [
            { name: "data", persistentVolumeClaim: { claimName: name } },
          ],
        },
      },
    },
  },
] as const;
