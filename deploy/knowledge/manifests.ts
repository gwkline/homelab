import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

export const manifests = {
  "cronjob-knowledge-reconcile.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: { name: "knowledge-reconcile", namespace: "agents" },
      spec: {
        concurrencyPolicy: "Forbid",
        failedJobsHistoryLimit: 3,
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 600,
            backoffLimit: 1,
            template: {
              metadata: { labels: { app: "knowledge-reconcile" } },
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    command: ["/usr/local/bin/knowledge", "reconcile"],
                    env: [
                      {
                        name: "KNOWLEDGE_INGEST_BASE_URL",
                        value:
                          "http://knowledge-ingest.agents.svc.cluster.local:3100",
                      },
                      {
                        name: "KNOWLEDGE_INGEST_TOKEN_FILE",
                        value: "/secrets/token",
                      },
                    ],
                    image: "ghcr.io/gwkline/homelab/knowledge:latest",
                    imagePullPolicy: "Always",
                    name: "knowledge-reconcile",
                    resources: {
                      limits: { memory: "128Mi" },
                      requests: { cpu: "25m", memory: "32Mi" },
                    },
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ["ALL"] },
                      readOnlyRootFilesystem: true,
                    },
                    volumeMounts: [
                      {
                        mountPath: "/secrets",
                        name: "knowledge-token",
                        readOnly: true,
                      },
                    ],
                  },
                ],
                restartPolicy: "Never",
                securityContext: {
                  runAsNonRoot: true,
                  runAsUser: 1000,
                  seccompProfile: { type: "RuntimeDefault" },
                },
                volumes: [
                  {
                    name: "knowledge-token",
                    secret: { secretName: "knowledge-api-token" },
                  },
                ],
              },
            },
          },
        },
        schedule: "*/30 * * * *",
        startingDeadlineSeconds: 300,
        successfulJobsHistoryLimit: 1,
      },
    },
  ],
  "deployment-knowledge-embedder.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        name: "knowledge-embedder",
        namespace: "agents",
      },
      spec: {
        replicas: 2,
        selector: {
          matchLabels: {
            app: "knowledge-embedder",
          },
        },
        template: {
          metadata: {
            labels: {
              app: "knowledge-embedder",
            },
          },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                image: "ghcr.io/gwkline/homelab/knowledge-embedder:latest",
                livenessProbe: {
                  httpGet: {
                    path: "/healthz",
                    port: "http",
                  },
                  periodSeconds: 30,
                  timeoutSeconds: 10,
                },
                name: "knowledge-embedder",
                ports: [
                  {
                    containerPort: 8080,
                    name: "http",
                  },
                ],
                readinessProbe: {
                  failureThreshold: 3,
                  httpGet: {
                    path: "/readyz",
                    port: "http",
                  },
                  periodSeconds: 10,
                  timeoutSeconds: 3,
                },
                resources: {
                  limits: {
                    cpu: "4",
                    memory: "1536Mi",
                  },
                  requests: {
                    cpu: "100m",
                    memory: "256Mi",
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
                volumeMounts: [
                  {
                    mountPath: "/tmp",
                    name: "tmp",
                  },
                ],
              },
            ],
            securityContext: {
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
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
            topologySpreadConstraints: [
              {
                labelSelector: { matchLabels: { app: "knowledge-embedder" } },
                maxSkew: 1,
                topologyKey: "kubernetes.io/hostname",
                whenUnsatisfiable: "ScheduleAnyway",
              },
            ],
            volumes: [
              {
                emptyDir: {
                  medium: "Memory",
                },
                name: "tmp",
              },
            ],
          },
        },
      },
    },
  ],
  "deployment-knowledge-ingest.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        name: "knowledge-ingest",
        namespace: "agents",
      },
      spec: {
        replicas: 1,
        selector: {
          matchLabels: {
            app: "knowledge-ingest",
          },
        },
        strategy: { type: "Recreate" },
        template: {
          metadata: {
            labels: {
              app: "knowledge-ingest",
            },
          },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                command: ["/usr/local/bin/knowledge", "ingest"],
                env: [
                  {
                    name: "KNOWLEDGE_INGEST_DATABASE_URL",
                    valueFrom: {
                      secretKeyRef: {
                        key: "databaseUrl",
                        name: "knowledge-db",
                      },
                    },
                  },
                  {
                    name: "GIT_SOURCE_TOKEN_FILE",
                    value: "/secrets-github/token",
                  },
                  {
                    name: "KNOWLEDGE_INGEST_TOKEN_FILE",
                    value: "/secrets/token",
                  },
                  {
                    name: "KNOWLEDGE_INGEST_CLAIM_BATCH",
                    value: "1",
                  },
                  {
                    name: "KNOWLEDGE_EMBEDDING_PROVIDER",
                    value: "openai",
                  },
                  {
                    name: "KNOWLEDGE_EMBEDDING_BASE_URL",
                    value:
                      "http://knowledge-embedder.agents.svc.cluster.local:8080",
                  },
                  {
                    name: "KNOWLEDGE_EMBEDDING_MODEL",
                    value: "BAAI/bge-small-en-v1.5",
                  },
                  {
                    name: "KNOWLEDGE_EMBEDDING_CONCURRENCY",
                    value: "1",
                  },
                  {
                    name: "KNOWLEDGE_EMBEDDING_BATCH_SIZE",
                    value: "8",
                  },
                  {
                    name: "TMPDIR",
                    value: "/tmp/git-cache",
                  },
                ],
                image: "ghcr.io/gwkline/homelab/knowledge:latest",
                livenessProbe: {
                  httpGet: {
                    path: "/healthz",
                    port: "http",
                  },
                  periodSeconds: 30,
                },
                name: "knowledge-ingest",
                ports: [
                  {
                    containerPort: 3100,
                    name: "http",
                  },
                ],
                readinessProbe: {
                  httpGet: {
                    path: "/readyz",
                    port: "http",
                  },
                  periodSeconds: 5,
                  timeoutSeconds: 3,
                },
                resources: {
                  limits: {
                    memory: "512Mi",
                  },
                  requests: {
                    cpu: "50m",
                    memory: "128Mi",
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
                volumeMounts: [
                  {
                    mountPath: "/secrets",
                    name: "knowledge-token",
                    readOnly: true,
                  },
                  {
                    mountPath: "/secrets-github",
                    name: "github-token",
                    readOnly: true,
                  },
                  {
                    mountPath: "/tmp",
                    name: "tmp",
                  },
                  {
                    mountPath: "/tmp/git-cache",
                    name: "git-cache",
                  },
                ],
              },
            ],
            securityContext: {
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            tolerations: ["not-ready", "unreachable"].map((condition) => ({
              effect: "NoExecute",
              key: `node.kubernetes.io/${condition}`,
              operator: "Exists",
              tolerationSeconds: 30,
            })),
            volumes: [
              {
                name: "knowledge-token",
                secret: {
                  items: [
                    {
                      key: "token",
                      path: "token",
                    },
                  ],
                  secretName: "knowledge-api-token",
                },
              },
              {
                name: "github-token",
                secret: {
                  items: [
                    {
                      key: "token",
                      path: "token",
                    },
                  ],
                  secretName: "github-token",
                },
              },
              {
                emptyDir: {
                  medium: "Memory",
                  sizeLimit: "64Mi",
                },
                name: "tmp",
              },
              {
                emptyDir: {
                  sizeLimit: "2Gi",
                },
                name: "git-cache",
              },
            ],
          },
        },
      },
    },
  ],
  "deployment-knowledge-retrieval.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        name: "knowledge-retrieval",
        namespace: "agents",
      },
      spec: {
        replicas: 2,
        selector: {
          matchLabels: {
            app: "knowledge-retrieval",
          },
        },
        template: {
          metadata: {
            labels: {
              app: "knowledge-retrieval",
            },
          },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                command: ["/usr/local/bin/knowledge", "retrieval"],
                env: [
                  {
                    name: "KNOWLEDGE_RETRIEVAL_DATABASE_URL",
                    valueFrom: {
                      secretKeyRef: {
                        key: "databaseUrl",
                        name: "knowledge-db",
                      },
                    },
                  },
                  {
                    name: "KNOWLEDGE_PG_POOL_MAX",
                    value: "5",
                  },
                  {
                    name: "KNOWLEDGE_RETRIEVAL_TOKEN_FILE",
                    value: "/secrets/token",
                  },
                  {
                    name: "KNOWLEDGE_RETRIEVAL_SEARCH_NAMESPACE",
                    value: "personal",
                  },
                  {
                    name: "KNOWLEDGE_RETRIEVAL_SEARCH_TOKEN_FILE",
                    value: "/secrets-search/token",
                  },
                  {
                    name: "KNOWLEDGE_INGEST_BASE_URL",
                    value:
                      "http://knowledge-ingest.agents.svc.cluster.local:3100",
                  },
                  {
                    name: "KNOWLEDGE_INGEST_TOKEN_FILE",
                    value: "/secrets/token",
                  },
                  {
                    name: "KNOWLEDGE_EMBEDDING_PROVIDER",
                    value: "openai",
                  },
                  {
                    name: "KNOWLEDGE_EMBEDDING_BASE_URL",
                    value:
                      "http://knowledge-embedder.agents.svc.cluster.local:8080",
                  },
                  {
                    name: "KNOWLEDGE_EMBEDDING_MODEL",
                    value: "BAAI/bge-small-en-v1.5",
                  },
                ],
                image: "ghcr.io/gwkline/homelab/knowledge:latest",
                livenessProbe: {
                  httpGet: {
                    path: "/healthz",
                    port: "http",
                  },
                  periodSeconds: 30,
                },
                name: "knowledge-retrieval",
                ports: [
                  {
                    containerPort: 3000,
                    name: "http",
                  },
                ],
                readinessProbe: {
                  failureThreshold: 3,
                  httpGet: {
                    path: "/readyz",
                    port: "http",
                  },
                  periodSeconds: 5,
                  timeoutSeconds: 3,
                },
                resources: {
                  limits: {
                    memory: "512Mi",
                  },
                  requests: {
                    cpu: "50m",
                    memory: "128Mi",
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
                volumeMounts: [
                  {
                    mountPath: "/secrets",
                    name: "knowledge-token",
                    readOnly: true,
                  },
                  {
                    mountPath: "/secrets-search",
                    name: "knowledge-search-token",
                    readOnly: true,
                  },
                  {
                    mountPath: "/tmp",
                    name: "tmp",
                  },
                ],
              },
            ],
            securityContext: {
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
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
            topologySpreadConstraints: [
              {
                labelSelector: { matchLabels: { app: "knowledge-retrieval" } },
                maxSkew: 1,
                topologyKey: "kubernetes.io/hostname",
                whenUnsatisfiable: "ScheduleAnyway",
              },
            ],
            volumes: [
              {
                name: "knowledge-token",
                secret: {
                  items: [
                    {
                      key: "token",
                      path: "token",
                    },
                  ],
                  secretName: "knowledge-api-token",
                },
              },
              {
                name: "knowledge-search-token",
                secret: {
                  items: [
                    {
                      key: "token",
                      path: "token",
                    },
                  ],
                  optional: true,
                  secretName: "knowledge-search-token",
                },
              },
              {
                emptyDir: {
                  medium: "Memory",
                  sizeLimit: "64Mi",
                },
                name: "tmp",
              },
            ],
          },
        },
      },
    },
  ],
  "externalsecret.yaml": [
    {
      apiVersion: "external-secrets.io/v1",
      kind: "ExternalSecret",
      metadata: {
        name: "knowledge-db",
        namespace: "agents",
      },
      spec: {
        data: [
          {
            remoteRef: {
              key: "knowledge-db/username",
            },
            secretKey: "username",
          },
          {
            remoteRef: {
              key: "knowledge-db/password",
            },
            secretKey: "password",
          },
        ],
        refreshInterval: "24h",
        secretStoreRef: {
          kind: "ClusterSecretStore",
          name: "onepassword",
        },
        target: {
          creationPolicy: "Owner",
          name: "knowledge-db",
          template: {
            data: {
              databaseUrl:
                "postgresql://{{ .username | trim }}:{{ .password | trim }}@pg-primary-rw.database.svc:5432/knowledge",
              password: "{{ .password | trim }}",
              username: "{{ .username | trim }}",
            },
            engineVersion: "v2",
          },
        },
      },
    },
    {
      apiVersion: "external-secrets.io/v1",
      kind: "ExternalSecret",
      metadata: {
        name: "knowledge-api-token",
        namespace: "agents",
      },
      spec: {
        data: [
          {
            remoteRef: {
              key: "knowledge-api-token/token",
            },
            secretKey: "token",
          },
        ],
        refreshInterval: "24h",
        secretStoreRef: {
          kind: "ClusterSecretStore",
          name: "onepassword",
        },
        target: {
          creationPolicy: "Owner",
          name: "knowledge-api-token",
          template: {
            data: {
              token: "{{ .token | trim }}",
            },
            engineVersion: "v2",
          },
        },
      },
    },
    {
      apiVersion: "external-secrets.io/v1",
      kind: "ExternalSecret",
      metadata: {
        name: "knowledge-search-token",
        namespace: "agents",
      },
      spec: {
        data: [
          {
            remoteRef: {
              key: "knowledge-search-token/token",
            },
            secretKey: "token",
          },
        ],
        refreshInterval: "24h",
        secretStoreRef: {
          kind: "ClusterSecretStore",
          name: "onepassword",
        },
        target: {
          creationPolicy: "Owner",
          name: "knowledge-search-token",
          template: {
            data: {
              token: "{{ .token | trim }}",
            },
            engineVersion: "v2",
          },
        },
      },
    },
  ],
  "ingress-knowledge.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: {
        annotations: {
          "tailscale.com/proxy-group": "homelab-ingress",
          "tailscale.com/tags": "tag:k8s-operator",
        },
        name: "knowledge",
        namespace: "agents",
      },
      spec: {
        defaultBackend: {
          service: {
            name: "knowledge-retrieval-http",
            port: {
              number: 3000,
            },
          },
        },
        ingressClassName: "tailscale",
        tls: [
          {
            hosts: ["knowledge"],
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
            "app.kubernetes.io/name": "knowledge",
          },
        },
      ],
      namespace: "agents",
      resources: [
        "externalsecret.yaml",
        "cronjob-knowledge-reconcile.yaml",
        "deployment-knowledge-ingest.yaml",
        "deployment-knowledge-retrieval.yaml",
        "deployment-knowledge-embedder.yaml",
        "pdb-knowledge.yaml",
        "service-knowledge-ingest.yaml",
        "service-knowledge-embedder.yaml",
        "ingress-knowledge.yaml",
        "netpol-knowledge.yaml",
      ],
    }),
  ],
  "netpol-knowledge.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-to-knowledge-embedder",
        namespace: "agents",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {
                  matchLabels: {
                    app: "knowledge-ingest",
                  },
                },
              },
              {
                podSelector: {
                  matchLabels: {
                    app: "knowledge-retrieval",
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
            app: "knowledge-embedder",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "knowledge-embedder-egress",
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
        ],
        podSelector: {
          matchLabels: {
            app: "knowledge-embedder",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-to-knowledge-retrieval",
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
                port: 3000,
                protocol: "TCP",
              },
            ],
          },
          {
            from: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "sandbox",
                  },
                },
                podSelector: {
                  matchLabels: {
                    "factory.gwkline.io/component": "orchestrator",
                  },
                },
              },
            ],
            ports: [
              {
                port: 3000,
                protocol: "TCP",
              },
            ],
          },
          {
            from: [
              {
                podSelector: {
                  matchLabels: {
                    app: "hermes",
                  },
                },
              },
              {
                podSelector: {
                  matchLabels: {
                    app: "t3code",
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
                port: 3000,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "knowledge-retrieval",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-to-knowledge-ingest",
        namespace: "agents",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {
                  matchLabels: {
                    app: "knowledge-retrieval",
                  },
                },
              },
              { podSelector: { matchLabels: { app: "knowledge-reconcile" } } },
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "backup",
                  },
                },
                podSelector: {
                  matchLabels: { app: "knowledge-personal-publish" },
                },
              },
              { podSelector: { matchLabels: { app: "victoriametrics" } } },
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
            app: "knowledge-ingest",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "knowledge-reconcile-egress", namespace: "agents" },
      spec: {
        egress: [
          {
            ports: [
              { port: 53, protocol: "UDP" },
              { port: 53, protocol: "TCP" },
            ],
            to: [
              {
                namespaceSelector: {
                  matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
                },
                podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
              },
            ],
          },
          {
            ports: [{ port: 3100, protocol: "TCP" }],
            to: [{ podSelector: { matchLabels: { app: "knowledge-ingest" } } }],
          },
        ],
        podSelector: { matchLabels: { app: "knowledge-reconcile" } },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "knowledge-retrieval-egress",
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
                port: 5432,
                protocol: "TCP",
              },
            ],
            to: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "database",
                  },
                },
                podSelector: {
                  matchLabels: {
                    "cnpg.io/cluster": "pg-primary",
                    "cnpg.io/podRole": "instance",
                  },
                },
              },
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "database",
                  },
                },
                podSelector: {
                  matchLabels: {
                    "cnpg.io/poolerName": "pg-primary-pooler-rw",
                  },
                },
              },
            ],
          },
          {
            ports: [
              {
                port: 3100,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "knowledge-ingest",
                  },
                },
              },
            ],
          },
          {
            ports: [
              {
                port: 8080,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "knowledge-embedder",
                  },
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "knowledge-retrieval",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "knowledge-ingest-egress",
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
                port: 5432,
                protocol: "TCP",
              },
            ],
            to: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "database",
                  },
                },
                podSelector: {
                  matchLabels: {
                    "cnpg.io/cluster": "pg-primary",
                    "cnpg.io/podRole": "instance",
                  },
                },
              },
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "database",
                  },
                },
                podSelector: {
                  matchLabels: {
                    "cnpg.io/poolerName": "pg-primary-pooler-rw",
                  },
                },
              },
            ],
          },
          {
            ports: [
              {
                port: 8080,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "knowledge-embedder",
                  },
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
            app: "knowledge-ingest",
          },
        },
        policyTypes: ["Egress"],
      },
    },
  ],
  "pdb-knowledge.yaml": [
    {
      apiVersion: "policy/v1",
      kind: "PodDisruptionBudget",
      metadata: {
        name: "knowledge-embedder",
        namespace: "agents",
      },
      spec: {
        maxUnavailable: 1,
        selector: { matchLabels: { app: "knowledge-embedder" } },
        unhealthyPodEvictionPolicy: "AlwaysAllow",
      },
    },
    {
      apiVersion: "policy/v1",
      kind: "PodDisruptionBudget",
      metadata: {
        name: "knowledge-retrieval",
        namespace: "agents",
      },
      spec: {
        maxUnavailable: 1,
        selector: { matchLabels: { app: "knowledge-retrieval" } },
        unhealthyPodEvictionPolicy: "AlwaysAllow",
      },
    },
  ],
  "service-knowledge-embedder.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "knowledge-embedder",
        namespace: "agents",
      },
      spec: {
        ports: [
          {
            name: "http",
            port: 8080,
            targetPort: "http",
          },
        ],
        selector: {
          app: "knowledge-embedder",
        },
        type: "ClusterIP",
      },
    },
  ],
  "service-knowledge-ingest.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "knowledge-ingest",
        namespace: "agents",
      },
      spec: {
        ports: [
          {
            name: "http",
            port: 3100,
            targetPort: "http",
          },
        ],
        selector: {
          app: "knowledge-ingest",
        },
        type: "ClusterIP",
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "knowledge-retrieval-http",
        namespace: "agents",
      },
      spec: {
        ports: [
          {
            name: "http",
            port: 3000,
            targetPort: "http",
          },
        ],
        selector: {
          app: "knowledge-retrieval",
        },
        type: "ClusterIP",
      },
    },
  ],
} satisfies ManifestBundle;
