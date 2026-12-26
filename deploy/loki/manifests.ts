import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";
import {
  observabilityBackup,
  observabilityFailover,
} from "../../scripts/ci/observability-backup.ts";

// renovate: datasource=docker depName=grafana/alloy
export const alloyImage =
  "grafana/alloy:v1.22.0@sha256:9acc2529bc1edb7f5b2bd801dd8334ebc80c158e3a9e5526ecd7c9a273d43189";

// renovate: datasource=docker depName=grafana/loki
export const lokiImage =
  "grafana/loki:3.7.10@sha256:b43c257ccfc925d4a50b8717cac61a3b51df8c48d01847936057e5c4075a24a7";

export const manifests = {
  ...observabilityBackup({
    collector: "alloy",
    name: "loki",
    schedule: "37 3 * * *",
    user: 10_001,
  }),
  "alloy.yaml": [
    {
      apiVersion: "v1",
      data: {
        "config.alloy": `discovery.kubernetes "pods" {
  role = "pod"
}

// Target labels become Loki stream labels. ONLY bounded, identifier-ish
// values are promoted here. Pod env (JOB_COMMAND command text, issue
// bodies, tokens) is never read, so it can never become a label —
// cardinality stays bounded, see deploy/loki/README.md.
discovery.relabel "pods" {
  targets = discovery.kubernetes.pods.targets

  // Exclude private library logs before the source opens a stream.
  rule {
    source_labels = ["__meta_kubernetes_namespace"]
    regex         = "^photos$"
    action        = "drop"
  }

  rule {
    source_labels = ["__meta_kubernetes_namespace"]
    target_label  = "namespace"
  }

  rule {
    source_labels = ["__meta_kubernetes_pod_name"]
    target_label  = "pod"
  }

  rule {
    source_labels = ["__meta_kubernetes_pod_container_name"]
    target_label  = "container"
  }

  // Workload: repo convention (\`app:\`), k8s convention
  // (\`app.kubernetes.io/name\`), kube-system components (\`k8s-app:\`).
  // All bounded sets; a pod normally carries only one of them.
  rule {
    source_labels = ["__meta_kubernetes_pod_label_app"]
    target_label  = "workload"
  }

  rule {
    source_labels = ["__meta_kubernetes_pod_label_app_kubernetes_io_name"]
    target_label  = "workload"
  }

  rule {
    source_labels = ["__meta_kubernetes_pod_label_k8s_app"]
    target_label  = "workload"
  }

  // Run identifier: the owning Job's name (hash-suffixed Job names).
  rule {
    source_labels = ["__meta_kubernetes_pod_label_batch_kubernetes_io_job_name"]
    target_label  = "job_name"
  }
}

loki.source.kubernetes "pods" {
  targets    = discovery.relabel.pods.output
  forward_to = [loki.process.redact.receiver]

  clustering {
    enabled = true
  }
}

// Redact credentials at source, before anything lands on disk in Loki.
// Best-effort pattern matching (see deploy/loki/README.md for what is
// covered and what is not).
loki.process "redact" {
  // Bearer/basic credentials wherever they appear: Authorization
  // headers, \`curl -H\` echoes, SDK dumps.
  stage.replace {
    expression = \`(?i)bearer\\s+[A-Za-z0-9\\-._~+/=]{8,}\`
    replace    = "Bearer [REDACTED]"
  }

  // Generic auth headers with any scheme (\`Authorization: token xyz\`,
  // \`x-api-key: ...\`, \`private-token: ...\`).
  stage.replace {
    expression = \`(?i)(authorization|x-api-key|api-key|private-token)["']?\\s*[:=]\\s*"?[^\\s"',}]+\`
    replace    = "\${1}[REDACTED]"
  }

  // GitHub token shapes, classic and fine-grained (literals required:
  // this is the redaction pattern itself).
  stage.replace {
    expression = \`github_pat_[A-Za-z0-9_]{20,}|gh[posur]_[A-Za-z0-9]{20,}\`
    replace    = "[REDACTED]"
  }

  // Model-provider API keys (OpenAI/Anthropic request dumps).
  stage.replace {
    expression = \`sk-[A-Za-z0-9\\-_]{20,}\`
    replace    = "[REDACTED]"
  }

  forward_to = [loki.write.default.receiver]
}

loki.write "default" {
  endpoint {
    url = "http://loki.agents.svc:3100/loki/api/v1/push"
  }

  wal {
    enabled = true
  }
}
`,
      },
      kind: "ConfigMap",
      metadata: {
        labels: {
          app: "alloy",
        },
        name: "alloy-config",
        namespace: "agents",
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "alloy-peers",
        namespace: "agents",
      },
      spec: {
        clusterIP: "None",
        ports: [{ name: "http", port: 12_345, targetPort: "http" }],
        publishNotReadyAddresses: true,
        selector: { app: "alloy", "app.kubernetes.io/component": "collector" },
      },
    },
    {
      apiVersion: "apps/v1",
      kind: "StatefulSet",
      metadata: {
        name: "alloy",
        namespace: "agents",
      },
      spec: {
        podManagementPolicy: "Parallel",
        replicas: 2,
        selector: {
          matchLabels: {
            app: "alloy",
            "app.kubernetes.io/component": "collector",
          },
        },
        serviceName: "alloy-peers",
        template: {
          metadata: {
            annotations: {
              "homelab.gwkline.io/log-scope": "exclude-photos",
            },
            labels: {
              app: "alloy",
              "app.kubernetes.io/component": "collector",
            },
          },
          spec: {
            ...observabilityFailover,
            automountServiceAccountToken: true,
            containers: [
              {
                args: [
                  "run",
                  "/etc/alloy/config.alloy",
                  "--storage.path=/var/lib/alloy/data",
                  "--server.http.listen-addr=0.0.0.0:12345",
                  "--stability.level=experimental",
                  "--cluster.enabled",
                  "--cluster.name=homelab-logs",
                  "--cluster.join-addresses=dns+alloy-peers.agents.svc:12345",
                  "--cluster.rejoin-interval=15s",
                  "--disable-reporting",
                ],
                image: alloyImage,
                name: "alloy",
                ports: [
                  {
                    containerPort: 12_345,
                    name: "http",
                  },
                ],
                readinessProbe: {
                  httpGet: {
                    path: "/-/ready",
                    port: "http",
                  },
                  periodSeconds: 10,
                },
                resources: {
                  limits: {
                    cpu: "500m",
                    "ephemeral-storage": "1536Mi",
                    memory: "512Mi",
                  },
                  requests: {
                    cpu: "50m",
                    "ephemeral-storage": "64Mi",
                    memory: "128Mi",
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
                volumeMounts: [
                  {
                    mountPath: "/etc/alloy",
                    name: "config",
                    readOnly: true,
                  },
                  {
                    mountPath: "/var/lib/alloy",
                    name: "data",
                  },
                  {
                    mountPath: "/tmp",
                    name: "tmp",
                  },
                ],
              },
            ],
            securityContext: {
              fsGroup: 65_534,
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            serviceAccountName: "alloy",
            topologySpreadConstraints: [
              {
                labelSelector: {
                  matchLabels: {
                    app: "alloy",
                    "app.kubernetes.io/component": "collector",
                  },
                },
                maxSkew: 1,
                topologyKey: "kubernetes.io/hostname",
                whenUnsatisfiable: "ScheduleAnyway",
              },
            ],
            volumes: [
              {
                configMap: {
                  name: "alloy-config",
                },
                name: "config",
              },
              {
                emptyDir: {
                  sizeLimit: "256Mi",
                },
                name: "tmp",
              },
            ],
          },
        },
        volumeClaimTemplates: [
          {
            metadata: { name: "data" },
            spec: {
              accessModes: ["ReadWriteOnce"],
              resources: { requests: { storage: "5Gi" } },
            },
          },
        ],
      },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: {
            "app.kubernetes.io/name": "loki",
          },
        },
      ],
      resources: [
        "loki.yaml",
        "alloy.yaml",
        "rbac.yaml",
        "netpol.yaml",
        "pdb.yaml",
        "backup-cronjob.yaml",
        "backup-secrets.yaml",
        "backup-netpol.yaml",
      ],
    }),
  ],
  "loki.yaml": [
    {
      apiVersion: "v1",
      data: {
        "loki.yaml": `auth_enabled: false

server:
  http_listen_port: 3100
  log_level: info

common:
  instance_addr: 127.0.0.1
  path_prefix: /var/lib/loki
  storage:
    filesystem:
      chunks_directory: /var/lib/loki/chunks
      rules_directory: /var/lib/loki/rules
  replication_factor: 1
  ring:
    kvstore:
      store: inmemory

schema_config:
  configs:
    - from: "2024-01-01"
      store: tsdb
      object_store: filesystem
      schema: v13
      index:
        prefix: index_
        period: 24h

storage_config:
  tsdb_shipper:
    active_index_directory: /var/lib/loki/tsdb-index
    cache_location: /var/lib/loki/tsdb-cache

compactor:
  working_directory: /var/lib/loki/compactor
  retention_enabled: true
  delete_request_store: filesystem

limits_config:
  # Outlives the Job TTL, so finished runs stay debuggable.
  retention_period: 720h
  # The rate limit is the disk guard: at 1 MB/s sustained, Loki writes
  # ~7 GB/day of compressed chunks (ADR-005 D3).
  ingestion_rate_mb: 1
  ingestion_burst_size_mb: 4
  max_global_streams_per_user: 50000
  max_query_series: 500
  reject_old_samples: true
  reject_old_samples_max_age: 168h
  allow_structured_metadata: false

analytics:
  reporting_enabled: false
`,
      },
      kind: "ConfigMap",
      metadata: {
        labels: {
          app: "loki",
        },
        name: "loki-config",
        namespace: "agents",
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        labels: {
          app: "loki",
        },
        name: "loki",
        namespace: "agents",
      },
      spec: {
        ports: [
          {
            name: "http",
            port: 3100,
            protocol: "TCP",
            targetPort: "http",
          },
        ],
        selector: {
          app: "loki",
        },
        type: "ClusterIP",
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        labels: {
          app: "loki",
        },
        name: "loki-headless",
        namespace: "agents",
      },
      spec: {
        clusterIP: "None",
        ports: [
          {
            name: "http",
            port: 3100,
            targetPort: "http",
          },
        ],
        selector: {
          app: "loki",
        },
      },
    },
    {
      apiVersion: "apps/v1",
      kind: "StatefulSet",
      metadata: {
        name: "loki",
        namespace: "agents",
      },
      spec: {
        replicas: 1,
        selector: {
          matchLabels: {
            app: "loki",
          },
        },
        serviceName: "loki-headless",
        template: {
          metadata: {
            labels: {
              app: "loki",
            },
          },
          spec: {
            ...observabilityFailover,
            automountServiceAccountToken: false,
            containers: [
              {
                args: ["-config.file=/etc/loki/config/loki.yaml"],
                image: lokiImage,
                livenessProbe: {
                  failureThreshold: 6,
                  httpGet: {
                    path: "/ready",
                    port: "http",
                  },
                  periodSeconds: 30,
                },
                name: "loki",
                ports: [
                  {
                    containerPort: 3100,
                    name: "http",
                  },
                ],
                readinessProbe: {
                  httpGet: {
                    path: "/ready",
                    port: "http",
                  },
                  periodSeconds: 10,
                },
                resources: {
                  limits: {
                    "ephemeral-storage": "1Gi",
                    memory: "1536Mi",
                  },
                  requests: {
                    cpu: "100m",
                    "ephemeral-storage": "64Mi",
                    memory: "256Mi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                  readOnlyRootFilesystem: true,
                  runAsGroup: 10_001,
                  runAsNonRoot: true,
                  runAsUser: 10_001,
                },
                startupProbe: {
                  failureThreshold: 60,
                  httpGet: {
                    path: "/ready",
                    port: "http",
                  },
                  periodSeconds: 5,
                },
                volumeMounts: [
                  {
                    mountPath: "/etc/loki/config",
                    name: "config",
                    readOnly: true,
                  },
                  {
                    mountPath: "/tmp",
                    name: "tmp",
                  },
                  {
                    mountPath: "/var/lib/loki",
                    name: "data",
                  },
                ],
              },
            ],
            priorityClassName: "homelab-platform",
            securityContext: {
              fsGroup: 10_001,
              fsGroupChangePolicy: "OnRootMismatch",
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            volumes: [
              {
                configMap: {
                  name: "loki-config",
                },
                name: "config",
              },
              {
                emptyDir: {
                  sizeLimit: "512Mi",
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
                  storage: "10Gi",
                },
              },
            },
          },
        ],
      },
    },
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "allow-alloy-peers", namespace: "agents" },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {
                  matchLabels: {
                    app: "alloy",
                    "app.kubernetes.io/component": "collector",
                  },
                },
              },
            ],
            ports: [{ port: 12_345, protocol: "TCP" }],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "alloy",
            "app.kubernetes.io/component": "collector",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-agents-to-loki",
        namespace: "agents",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {
                  matchLabels: {
                    app: "alloy",
                  },
                },
              },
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
                port: 3100,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "loki",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
  ],
  "rbac.yaml": [
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: {
        name: "alloy",
        namespace: "agents",
      },
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRole",
      metadata: {
        name: "alloy-logs",
      },
      rules: [
        {
          apiGroups: [""],
          resources: ["pods"],
          verbs: ["get", "list", "watch"],
        },
        {
          apiGroups: [""],
          resources: ["pods/log"],
          verbs: ["get"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRoleBinding",
      metadata: {
        name: "alloy-logs",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "alloy-logs",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "alloy",
          namespace: "agents",
        },
      ],
    },
  ],
} satisfies ManifestBundle;
