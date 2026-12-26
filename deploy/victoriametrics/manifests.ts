import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";
import {
  observabilityBackup,
  observabilityFailover,
} from "../../scripts/ci/observability-backup.ts";

// renovate: datasource=docker depName=registry.k8s.io/kube-state-metrics/kube-state-metrics
export const kubeStateMetricsImage =
  "registry.k8s.io/kube-state-metrics/kube-state-metrics:v2.20.0@sha256:42cfe3723a5f058171c627537fb57a3ea0f26e4380fa18555a95cb1a1b4cfc5b";

// renovate: datasource=docker depName=victoriametrics/victoria-metrics
export const victoriaMetricsImage =
  "victoriametrics/victoria-metrics:v1.156.0@sha256:da8a90ac0912f16589be2b96a6441a2fca4bca415c83783d972d92e3b5b66970";

export const manifests = {
  ...observabilityBackup({
    collector: "kube-state-metrics",
    name: "victoriametrics",
    schedule: "57 3 * * *",
    user: 1000,
  }),
  "kube-state-metrics.yaml": [
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: {
        name: "kube-state-metrics",
        namespace: "agents",
      },
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRole",
      metadata: {
        name: "kube-state-metrics",
      },
      rules: [
        {
          apiGroups: [""],
          resources: ["pods", "nodes", "persistentvolumeclaims"],
          verbs: ["get", "list", "watch"],
        },
        {
          apiGroups: ["apps"],
          resources: ["deployments", "statefulsets", "daemonsets"],
          verbs: ["get", "list", "watch"],
        },
        {
          apiGroups: ["batch"],
          resources: ["jobs", "cronjobs"],
          verbs: ["get", "list", "watch"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRoleBinding",
      metadata: {
        name: "kube-state-metrics",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "kube-state-metrics",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "kube-state-metrics",
          namespace: "agents",
        },
      ],
    },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        name: "kube-state-metrics",
        namespace: "agents",
      },
      spec: {
        replicas: 1,
        selector: {
          matchLabels: {
            app: "kube-state-metrics",
          },
        },
        template: {
          metadata: {
            labels: {
              app: "kube-state-metrics",
            },
          },
          spec: {
            ...observabilityFailover,
            automountServiceAccountToken: true,
            containers: [
              {
                args: [
                  "--resources=nodes,pods,jobs,cronjobs,deployments,statefulsets,daemonsets,persistentvolumeclaims",
                ],
                image: kubeStateMetricsImage,
                livenessProbe: {
                  failureThreshold: 6,
                  httpGet: {
                    path: "/healthz",
                    port: "http",
                  },
                  periodSeconds: 15,
                },
                name: "kube-state-metrics",
                ports: [
                  {
                    containerPort: 8080,
                    name: "http",
                  },
                ],
                readinessProbe: {
                  httpGet: {
                    path: "/healthz",
                    port: "http",
                  },
                  periodSeconds: 10,
                },
                resources: {
                  limits: {
                    cpu: "200m",
                    "ephemeral-storage": "256Mi",
                    memory: "256Mi",
                  },
                  requests: {
                    cpu: "20m",
                    "ephemeral-storage": "16Mi",
                    memory: "64Mi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                  readOnlyRootFilesystem: true,
                  runAsGroup: 65_534,
                  runAsNonRoot: true,
                  runAsUser: 65_534,
                },
              },
            ],
            securityContext: {
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            serviceAccountName: "kube-state-metrics",
          },
        },
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        labels: {
          app: "kube-state-metrics",
        },
        name: "kube-state-metrics",
        namespace: "agents",
      },
      spec: {
        ports: [
          {
            name: "http",
            port: 8080,
            protocol: "TCP",
            targetPort: "http",
          },
        ],
        selector: {
          app: "kube-state-metrics",
        },
        type: "ClusterIP",
      },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: {
            "app.kubernetes.io/name": "victoriametrics",
          },
        },
      ],
      resources: [
        "victoriametrics.yaml",
        "kube-state-metrics.yaml",
        "rbac.yaml",
        "netpol.yaml",
        "pdb.yaml",
        "backup-cronjob.yaml",
        "backup-secrets.yaml",
        "backup-netpol.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-console-to-victoriametrics",
        namespace: "agents",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {
                  matchLabels: {
                    app: "console",
                  },
                },
              },
            ],
            ports: [
              {
                port: 8428,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "victoriametrics",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-victoriametrics-to-kube-state-metrics",
        namespace: "agents",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {
                  matchLabels: {
                    app: "victoriametrics",
                  },
                },
              },
            ],
            ports: [
              {
                port: 8080,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "kube-state-metrics",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "victoriametrics-egress-kubelet",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 10_250,
                protocol: "TCP",
              },
            ],
            to: [
              {
                ipBlock: {
                  cidr: "192.168.0.0/16",
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "victoriametrics",
          },
        },
        policyTypes: ["Egress"],
      },
    },
  ],
  "rbac.yaml": [
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: {
        name: "victoriametrics",
        namespace: "agents",
      },
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRole",
      metadata: {
        name: "victoriametrics-scrape",
      },
      rules: [
        {
          apiGroups: [""],
          resources: ["nodes"],
          verbs: ["get", "list", "watch"],
        },
        {
          apiGroups: [""],
          resources: ["nodes/metrics"],
          verbs: ["get"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRoleBinding",
      metadata: {
        name: "victoriametrics-scrape",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "victoriametrics-scrape",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "victoriametrics",
          namespace: "agents",
        },
      ],
    },
  ],
  "victoriametrics.yaml": [
    {
      apiVersion: "v1",
      data: {
        "promscrape.yml": `global:
  scrape_interval: 30s

scrape_configs:
  - job_name: kubelet
    scheme: https
    metrics_path: /metrics
    kubernetes_sd_configs:
      - role: node
    bearer_token_file: /var/run/secrets/kubernetes.io/serviceaccount/token
    tls_config:
      ca_file: /var/run/secrets/kubernetes.io/serviceaccount/ca.crt
    relabel_configs:
      - source_labels: [__meta_kubernetes_node_name]
        target_label: node
      - source_labels: [__meta_kubernetes_node_name]
        target_label: instance

  - job_name: cadvisor
    scheme: https
    metrics_path: /metrics/cadvisor
    kubernetes_sd_configs:
      - role: node
    bearer_token_file: /var/run/secrets/kubernetes.io/serviceaccount/token
    tls_config:
      ca_file: /var/run/secrets/kubernetes.io/serviceaccount/ca.crt
    relabel_configs:
      - source_labels: [__meta_kubernetes_node_name]
        target_label: node
      - source_labels: [__meta_kubernetes_node_name]
        target_label: instance

  - job_name: kube-state-metrics
    static_configs:
      - targets: ["kube-state-metrics.agents.svc:8080"]

  # ESO's controller: ExternalSecret Ready conditions for alerting.
  - job_name: external-secrets
    static_configs:
      - targets: ["external-secrets-metrics.external-secrets.svc:8080"]

  - job_name: victoriametrics
    static_configs:
      - targets: ["localhost:8428"]
`,
      },
      kind: "ConfigMap",
      metadata: {
        labels: {
          app: "victoriametrics",
        },
        name: "victoriametrics-scrape",
        namespace: "agents",
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        labels: {
          app: "victoriametrics",
        },
        name: "victoriametrics",
        namespace: "agents",
      },
      spec: {
        ports: [
          {
            name: "http",
            port: 8428,
            protocol: "TCP",
            targetPort: "http",
          },
        ],
        selector: {
          app: "victoriametrics",
        },
        type: "ClusterIP",
      },
    },
    {
      apiVersion: "apps/v1",
      kind: "StatefulSet",
      metadata: {
        name: "victoriametrics",
        namespace: "agents",
      },
      spec: {
        replicas: 1,
        selector: {
          matchLabels: {
            app: "victoriametrics",
          },
        },
        serviceName: "victoriametrics",
        template: {
          metadata: {
            labels: {
              app: "victoriametrics",
            },
          },
          spec: {
            ...observabilityFailover,
            automountServiceAccountToken: true,
            containers: [
              {
                args: [
                  "-storageDataPath=/var/lib/victoria-metrics",
                  "-retentionPeriod=30d",
                  "-promscrape.config=/etc/vm/promscrape.yml",
                  "-storage.minFreeDiskSpaceBytes=15GB",
                  "-snapshotsMaxAge=48h",
                ],
                image: victoriaMetricsImage,
                livenessProbe: {
                  failureThreshold: 6,
                  httpGet: {
                    path: "/health",
                    port: "http",
                  },
                  periodSeconds: 30,
                },
                name: "victoriametrics",
                ports: [
                  {
                    containerPort: 8428,
                    name: "http",
                  },
                ],
                readinessProbe: {
                  httpGet: {
                    path: "/health",
                    port: "http",
                  },
                  periodSeconds: 10,
                },
                resources: {
                  limits: {
                    cpu: "1",
                    "ephemeral-storage": "2Gi",
                    memory: "2Gi",
                  },
                  requests: {
                    cpu: "250m",
                    "ephemeral-storage": "64Mi",
                    memory: "512Mi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                  readOnlyRootFilesystem: true,
                  runAsGroup: 1000,
                  runAsNonRoot: true,
                  runAsUser: 1000,
                },
                startupProbe: {
                  failureThreshold: 30,
                  httpGet: {
                    path: "/health",
                    port: "http",
                  },
                  periodSeconds: 5,
                },
                volumeMounts: [
                  {
                    mountPath: "/etc/vm",
                    name: "config",
                    readOnly: true,
                  },
                  {
                    mountPath: "/tmp",
                    name: "tmp",
                  },
                  {
                    mountPath: "/var/lib/victoria-metrics",
                    name: "data",
                  },
                ],
              },
            ],
            priorityClassName: "homelab-platform",
            securityContext: {
              fsGroup: 1000,
              fsGroupChangePolicy: "OnRootMismatch",
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            serviceAccountName: "victoriametrics",
            volumes: [
              {
                configMap: {
                  name: "victoriametrics-scrape",
                },
                name: "config",
              },
              {
                emptyDir: {
                  sizeLimit: "1Gi",
                },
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
                  storage: "15Gi",
                },
              },
            },
          },
        ],
      },
    },
  ],
} satisfies ManifestBundle;
