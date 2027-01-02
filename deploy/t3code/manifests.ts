import { agentBoard } from "../../apps/console-board/listeners.ts";
import {
  dnsEgress,
  externalSecret,
  kustomization,
  publicInternet,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";
import {
  hubClientMounts,
  hubClientVolumes,
  hubEgress,
} from "../cliproxyapi/clients.ts";

const t3codeImage = "ghcr.io/gwkline/homelab/t3code:latest";

export const manifests = {
  "claude-oauth.yaml": [
    externalSecret("claude-oauth", "agents", "claude-oauth", ["token"]),
  ],
  "configmap.yaml": [
    {
      apiVersion: "v1",
      data: {
        repos: `https://github.com/gwkline/homelab.git
https://github.com/gwkline/personal-site.git
https://github.com/gwkline/plantry.git
https://github.com/gwkline/launchpad.git
`,
      },
      kind: "ConfigMap",
      metadata: {
        name: "t3code-workspaces",
        namespace: "agents",
      },
    },
  ],
  "executor.yaml": [
    {
      apiVersion: "v1",
      data: {
        "client-id": "t3code",
        "mcp-url": "http://executor.agents.svc:8080/mcp",
      },
      kind: "ConfigMap",
      metadata: {
        name: "t3code-executor",
        namespace: "agents",
      },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: {
            "app.kubernetes.io/name": "t3code",
          },
        },
      ],
      resources: [
        "t3state-pvc.yaml",
        "claude-oauth.yaml",
        "configmap.yaml",
        "executor.yaml",
        "skills-sync.yaml",
        "rbac.yaml",
        "netpol.yaml",
        "service.yaml",
        "pdb.yaml",
        "statefulset.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-tailscale-to-t3code",
        namespace: "agents",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "tailscale",
                  },
                },
              },
            ],
            ports: [
              {
                port: 3773,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "t3code",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    // t3code runs agents on repo content, so its egress is an allowlist. The
    // read-only Kubernetes API comes from t3code-kube-api in deploy/policies.
    // No LAN, tailnet, link-local or other in-cluster services.
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "t3code-egress",
        namespace: "agents",
      },
      spec: {
        egress: [
          dnsEgress,
          ...hubEgress,
          {
            ports: [
              {
                port: 4400,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "executor",
                  },
                },
              },
            ],
          },
          {
            ports: [
              {
                port: 3000,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "knowledge-retrieval",
                  },
                },
              },
            ],
          },
          {
            to: [publicInternet],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "t3code",
          },
        },
        policyTypes: ["Egress"],
      },
    },
  ],
  "pdb.yaml": [
    {
      apiVersion: "policy/v1",
      kind: "PodDisruptionBudget",
      metadata: {
        name: "t3code",
        namespace: "agents",
      },
      spec: {
        maxUnavailable: 1,
        selector: {
          matchLabels: {
            app: "t3code",
          },
        },
        unhealthyPodEvictionPolicy: "AlwaysAllow",
      },
    },
  ],
  "rbac.yaml": [
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: {
        name: "t3code-readonly",
        namespace: "agents",
      },
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRole",
      metadata: {
        name: "t3code-cluster-reader",
      },
      rules: [
        {
          apiGroups: [""],
          resources: [
            "pods",
            "pods/log",
            "events",
            "nodes",
            "namespaces",
            "services",
            "persistentvolumeclaims",
          ],
          verbs: ["get", "list"],
        },
        {
          apiGroups: ["apps"],
          resources: ["deployments", "statefulsets", "daemonsets"],
          verbs: ["get", "list"],
        },
        {
          apiGroups: ["batch"],
          resources: ["cronjobs", "jobs"],
          verbs: ["get", "list"],
        },
        {
          apiGroups: ["metrics.k8s.io"],
          resources: ["pods", "nodes"],
          verbs: ["get", "list"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRoleBinding",
      metadata: {
        name: "t3code-cluster-reader",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "t3code-cluster-reader",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "t3code-readonly",
          namespace: "agents",
        },
      ],
    },
  ],
  "service.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "t3code-headless",
        namespace: "agents",
      },
      spec: {
        clusterIP: "None",
        ports: [
          {
            name: "http",
            port: 3773,
            targetPort: "http",
          },
        ],
        selector: {
          app: "t3code",
        },
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "t3code-0",
        namespace: "agents",
      },
      spec: {
        ports: [
          {
            name: "http",
            port: 3773,
            targetPort: "http",
          },
        ],
        selector: {
          app: "t3code",
          "statefulset.kubernetes.io/pod-name": "t3code-0",
        },
        type: "ClusterIP",
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: {
        annotations: {
          "tailscale.com/proxy-group": "homelab-ingress",
          "tailscale.com/tags": "tag:k8s-operator",
        },
        name: "t3code-0",
        namespace: "agents",
      },
      spec: {
        defaultBackend: {
          service: {
            name: "t3code-0",
            port: {
              number: 3773,
            },
          },
        },
        ingressClassName: "tailscale",
        tls: [
          {
            hosts: ["t3code-0"],
          },
        ],
      },
    },
  ],
  "skills-sync.yaml": [
    {
      apiVersion: "v1",
      data: {
        allowlist: `autonomous-ai-agents/searching-coding-agent-history
devops/homelab-cluster-bringup
software-development/homelab-k3s-ops
software-development/poteto-mode
`,
        ref: `445e4255288732efb00c8878151610c2669f5e93
`,
      },
      kind: "ConfigMap",
      metadata: {
        name: "t3code-skills-sync",
        namespace: "agents",
      },
    },
  ],
  "statefulset.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "StatefulSet",
      metadata: {
        name: "t3code",
        namespace: "agents",
      },
      spec: {
        persistentVolumeClaimRetentionPolicy: {
          whenDeleted: "Retain",
          whenScaled: "Retain",
        },
        replicas: 1,
        selector: {
          matchLabels: {
            app: "t3code",
          },
        },
        serviceName: "t3code-headless",
        template: {
          metadata: {
            labels: {
              app: "t3code",
            },
          },
          spec: {
            automountServiceAccountToken: true,
            containers: [
              {
                env: [
                  agentBoard("t3code"),
                  {
                    name: "GITHUB_TOKEN_FILE",
                    value: "/secrets/token",
                  },
                  {
                    name: "WORKSPACE_REPOS",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "repos",
                        name: "t3code-workspaces",
                      },
                    },
                  },
                  {
                    name: "EXECUTOR_MCP_URL",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "mcp-url",
                        name: "t3code-executor",
                      },
                    },
                  },
                  {
                    name: "EXECUTOR_CLIENT_ID",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "client-id",
                        name: "t3code-executor",
                      },
                    },
                  },
                  {
                    name: "EXECUTOR_CLIENT_TOKEN",
                    valueFrom: {
                      secretKeyRef: {
                        key: "token",
                        name: "executor-client",
                        optional: true,
                      },
                    },
                  },
                  {
                    name: "CLAUDE_CODE_OAUTH_TOKEN",
                    valueFrom: {
                      secretKeyRef: {
                        key: "token",
                        name: "claude-oauth",
                        optional: true,
                      },
                    },
                  },
                  {
                    name: "PLAYWRIGHT_BROWSERS_PATH",
                    value: "/home/node/.t3/tools/playwright",
                  },
                  {
                    name: "XDG_CACHE_HOME",
                    value: "/home/node/.t3/cache",
                  },
                  {
                    name: "npm_config_cache",
                    value: "/home/node/.t3/cache/npm",
                  },
                  {
                    name: "UV_CACHE_DIR",
                    value: "/home/node/.t3/cache/uv",
                  },
                  {
                    name: "CARGO_HOME",
                    value: "/home/node/.t3/cache/cargo",
                  },
                ],
                image: t3codeImage,
                name: "t3code",
                ports: [
                  {
                    containerPort: 3773,
                    name: "http",
                  },
                ],
                resources: {
                  limits: {
                    "ephemeral-storage": "8Gi",
                    memory: "6Gi",
                  },
                  requests: {
                    cpu: "1",
                    "ephemeral-storage": "1Gi",
                    memory: "2Gi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                  readOnlyRootFilesystem: true,
                  runAsNonRoot: true,
                  runAsUser: 1000,
                },
                startupProbe: {
                  failureThreshold: 30,
                  httpGet: {
                    path: "/",
                    port: "http",
                  },
                  periodSeconds: 10,
                },
                volumeMounts: [
                  ...hubClientMounts,
                  {
                    mountPath: "/data",
                    name: "data",
                  },
                  {
                    mountPath: "/home/node",
                    name: "home",
                  },
                  {
                    mountPath: "/home/node/.t3",
                    name: "t3state",
                  },
                  {
                    mountPath: "/secrets",
                    name: "github-token",
                    readOnly: true,
                  },
                  {
                    mountPath: "/tmp",
                    name: "tmp",
                  },
                ],
              },
            ],
            initContainers: [
              {
                command: [
                  "sh",
                  "-c",
                  `if node /usr/local/lib/skills-sync/main.mjs sync; then
  echo "[skills-sync] OK"
else
  echo "[skills-sync] FAILED (degraded) — see \${SKILLS_STATUS_FILE}; pod continues on stale skills" >&2
fi
exit 0
`,
                ],
                env: [
                  {
                    name: "HOME",
                    value: "/tmp",
                  },
                  {
                    name: "GITHUB_TOKEN_FILE",
                    value: "/secrets/token",
                  },
                  {
                    name: "SKILLS_REF",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "ref",
                        name: "t3code-skills-sync",
                      },
                    },
                  },
                  {
                    name: "SKILLS_ALLOWLIST",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "allowlist",
                        name: "t3code-skills-sync",
                      },
                    },
                  },
                  {
                    name: "SKILLS_TARGET",
                    value: "/data/skills-generated",
                  },
                  {
                    name: "SKILLS_STATUS_FILE",
                    value: "/data/skills-sync/status.json",
                  },
                ],
                image: t3codeImage,
                name: "skills-sync",
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                  readOnlyRootFilesystem: true,
                  runAsNonRoot: true,
                  runAsUser: 1000,
                },
                volumeMounts: [
                  {
                    mountPath: "/data",
                    name: "data",
                  },
                  {
                    mountPath: "/secrets",
                    name: "github-token",
                    readOnly: true,
                  },
                  {
                    mountPath: "/tmp",
                    name: "skills-sync-tmp",
                  },
                ],
              },
            ],
            securityContext: {
              fsGroup: 1000,
              fsGroupChangePolicy: "OnRootMismatch",
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            serviceAccountName: "t3code-readonly",
            terminationGracePeriodSeconds: 60,
            tolerations: [
              {
                effect: "NoExecute",
                key: "node.kubernetes.io/not-ready",
                operator: "Exists",
                tolerationSeconds: 30,
              },
              {
                effect: "NoExecute",
                key: "node.kubernetes.io/unreachable",
                operator: "Exists",
                tolerationSeconds: 30,
              },
            ],
            volumes: [
              ...hubClientVolumes,
              {
                name: "github-token",
                secret: {
                  optional: true,
                  secretName: "github-token",
                },
              },
              {
                name: "t3state",
                persistentVolumeClaim: {
                  claimName: "t3state-t3code-0",
                },
              },
              {
                emptyDir: {},
                name: "home",
              },
              {
                emptyDir: {
                  sizeLimit: "256Mi",
                },
                name: "skills-sync-tmp",
              },
              {
                emptyDir: {},
                name: "tmp",
              },
            ],
          },
        },
        volumeClaimTemplates: [
          {
            metadata: {
              name: "data",
            },
            spec: {
              accessModes: ["ReadWriteOnce"],
              resources: {
                requests: {
                  storage: "20Gi",
                },
              },
            },
          },
        ],
      },
    },
  ],
  "t3state-pvc.yaml": [
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: {
        name: "t3state-t3code-0",
        namespace: "agents",
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: {
          requests: {
            storage: "5Gi",
          },
        },
      },
    },
  ],
} satisfies ManifestBundle;
