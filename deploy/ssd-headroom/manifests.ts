import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

export const manifests = {
  "kustomization.yaml": [
    {
      apiVersion: "kustomize.config.k8s.io/v1beta1",
      components: ["../../components/labels"],
      configMapGenerator: [
        {
          files: ["monitor.cjs"],
          name: "work-ssd-headroom-code",
        },
      ],
      kind: "Kustomization",
      namespace: "agents",
      resources: ["monitor.yaml"],
    },
  ],
  "monitor.yaml": [
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: {
        name: "work-ssd-headroom",
        namespace: "agents",
      },
    },
    {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: {
        name: "work-ssd-headroom-state",
        namespace: "agents",
      },
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "Role",
      metadata: {
        name: "work-ssd-headroom",
        namespace: "agents",
      },
      rules: [
        {
          apiGroups: [""],
          resourceNames: ["work-ssd-headroom-state"],
          resources: ["configmaps"],
          verbs: ["get", "patch"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "work-ssd-headroom",
        namespace: "agents",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "work-ssd-headroom",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "work-ssd-headroom",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "work-ssd-headroom-egress",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 53,
                protocol: "UDP",
              },
              {
                port: 53,
                protocol: "TCP",
              },
            ],
            to: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "kube-system",
                  },
                },
                podSelector: {
                  matchLabels: {
                    "k8s-app": "kube-dns",
                  },
                },
              },
            ],
          },
          {
            ports: [
              {
                port: 8428,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "victoriametrics",
                  },
                },
              },
              {
                ipBlock: {
                  cidr: "10.42.0.0/16",
                },
              },
              {
                ipBlock: {
                  cidr: "10.43.0.0/16",
                },
              },
            ],
          },
          {
            ports: [
              {
                port: 443,
                protocol: "TCP",
              },
            ],
            to: [
              {
                ipBlock: {
                  cidr: "0.0.0.0/0",
                  except: [
                    "10.0.0.0/8",
                    "172.16.0.0/12",
                    "192.168.0.0/16",
                    "169.254.0.0/16",
                    "100.64.0.0/10",
                  ],
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "work-ssd-headroom",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: {
        name: "work-ssd-headroom",
        namespace: "agents",
      },
      spec: {
        concurrencyPolicy: "Forbid",
        failedJobsHistoryLimit: 3,
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 100,
            backoffLimit: 0,
            template: {
              metadata: {
                labels: {
                  app: "work-ssd-headroom",
                },
              },
              spec: {
                automountServiceAccountToken: true,
                containers: [
                  {
                    command: ["node", "/monitor/monitor.cjs"],
                    image:
                      "ghcr.io/gwkline/homelab/ops@sha256:2b1362230dd7bf2d3d86d4c871d39f5a9b84260fcbd37d91f3e5efe279ca3ee7",
                    name: "monitor",
                    resources: {
                      limits: {
                        "ephemeral-storage": "64Mi",
                        memory: "96Mi",
                      },
                      requests: {
                        cpu: "10m",
                        "ephemeral-storage": "16Mi",
                        memory: "32Mi",
                      },
                    },
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: {
                        drop: ["ALL"],
                      },
                      readOnlyRootFilesystem: true,
                    },
                    volumeMounts: [
                      {
                        mountPath: "/monitor",
                        name: "code",
                        readOnly: true,
                      },
                      {
                        mountPath: "/run/disk-alert",
                        name: "notify",
                        readOnly: true,
                      },
                    ],
                  },
                ],
                restartPolicy: "Never",
                securityContext: {
                  fsGroup: 1000,
                  runAsGroup: 1000,
                  runAsNonRoot: true,
                  runAsUser: 1000,
                  seccompProfile: {
                    type: "RuntimeDefault",
                  },
                },
                serviceAccountName: "work-ssd-headroom",
                volumes: [
                  {
                    configMap: {
                      name: "work-ssd-headroom-code",
                    },
                    name: "code",
                  },
                  {
                    name: "notify",
                    secret: {
                      defaultMode: 288,
                      secretName: "grafana-ntfy",
                    },
                  },
                ],
              },
            },
            ttlSecondsAfterFinished: 86_400,
          },
        },
        schedule: "*/10 * * * *",
        startingDeadlineSeconds: 180,
        successfulJobsHistoryLimit: 2,
        suspend: false,
      },
    },
  ],
} as const satisfies ManifestBundle;
