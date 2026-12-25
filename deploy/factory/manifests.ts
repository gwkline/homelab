import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

export const manifests = {
  "collector-cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: {
        labels: {
          "factory.gwkline.io/component": "collector",
        },
        name: "factory-collector",
        namespace: "sandbox",
      },
      spec: {
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 900,
            template: {
              metadata: {
                labels: {
                  "factory.gwkline.io/profile": "collector",
                },
              },
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    env: [
                      {
                        name: "FACTORY_REPOS",
                        value: "gwkline/homelab,gwkline/launchpad",
                      },
                      {
                        name: "FACTORY_ELIGIBILITY_LABEL",
                        value: "factory",
                      },
                      {
                        name: "FACTORY_DEFAULT_PROFILE",
                        value: "code-pr",
                      },
                      {
                        name: "FACTORY_RULE_VERSION",
                        value: "v1",
                      },
                      {
                        name: "FACTORY_SINCE",
                      },
                      {
                        name: "FACTORY_COLLECTOR_DRY_RUN",
                        value: "false",
                      },
                      {
                        name: "GITHUB_APP_ID",
                        valueFrom: {
                          secretKeyRef: {
                            key: "app-id",
                            name: "github-app",
                            optional: true,
                          },
                        },
                      },
                      {
                        name: "GITHUB_APP_INSTALLATION_ID",
                        valueFrom: {
                          secretKeyRef: {
                            key: "installation-id",
                            name: "github-app",
                            optional: true,
                          },
                        },
                      },
                      {
                        name: "GITHUB_APP_PRIVATE_KEY_FILE",
                        value: "/secrets/github-app/private-key",
                      },
                      {
                        name: "GH_TOKEN",
                        valueFrom: {
                          secretKeyRef: {
                            key: "token",
                            name: "github-token",
                            optional: true,
                          },
                        },
                      },
                    ],
                    image: "ghcr.io/gwkline/homelab/factory/collector:latest",
                    name: "collector",
                    resources: {
                      limits: {
                        cpu: "500m",
                        memory: "512Mi",
                      },
                      requests: {
                        cpu: "100m",
                        memory: "128Mi",
                      },
                    },
                    volumeMounts: [
                      {
                        mountPath: "/tmp",
                        name: "tmp",
                      },
                      {
                        mountPath: "/secrets/github-app",
                        name: "github-app",
                        readOnly: true,
                      },
                    ],
                  },
                ],
                serviceAccountName: "factory-collector",
                volumes: [
                  {
                    name: "github-app",
                    secret: {
                      optional: true,
                      secretName: "github-app",
                    },
                  },
                ],
              },
            },
          },
        },
        schedule: "5 * * * *",
      },
    },
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: {
        name: "factory-collector",
        namespace: "sandbox",
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-factory-collector",
        namespace: "sandbox",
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
            "factory.gwkline.io/profile": "collector",
          },
        },
        policyTypes: ["Ingress", "Egress"],
      },
    },
  ],
  "knowledge-context-secret.yaml": [
    {
      apiVersion: "external-secrets.io/v1",
      kind: "ExternalSecret",
      metadata: {
        name: "knowledge-api-token",
        namespace: "sandbox",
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
        refreshInterval: "1h",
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
  ],
  "kustomization.yaml": [
    {
      apiVersion: "kustomize.config.k8s.io/v1beta1",
      components: [
        "../../components/labels",
        "../../components/factory-cronjob",
      ],
      kind: "Kustomization",
      labels: [
        {
          includeSelectors: false,
          pairs: {
            "app.kubernetes.io/name": "factory",
          },
        },
      ],
      resources: [
        "collector-cronjob.yaml",
        "knowledge-context-secret.yaml",
        "opencode-auth-secret.yaml",
        "profile-code-pr.yaml",
        "profile-security.yaml",
        "medic-cronjob.yaml",
        "orchestrator-cronjob.yaml",
        "orchestrator-launchpad-cronjob.yaml",
        "security-cronjob.yaml",
        "reviewer-cronjob.yaml",
        "reviewer-launchpad-cronjob.yaml",
        "sweeper-cronjob.yaml",
        "reclaimer-cronjob.yaml",
      ],
    },
  ],
  "medic-cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: {
        labels: {
          "factory.gwkline.io/component": "medic",
        },
        name: "factory-medic",
        namespace: "sandbox",
      },
      spec: {
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 900,
            template: {
              metadata: {
                labels: {
                  "factory.gwkline.io/component": "medic",
                  "factory.gwkline.io/profile": "reviewer",
                },
              },
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    command: ["node", "/app/apps/factory/medic/main.ts"],
                    env: [
                      {
                        name: "FACTORY_REPO",
                        value: "gwkline/homelab",
                      },
                      {
                        name: "GH_CONFIG_DIR",
                        value: "/tmp/gh",
                      },
                      {
                        name: "GH_TOKEN",
                        valueFrom: {
                          secretKeyRef: {
                            key: "token",
                            name: "github-token",
                            optional: false,
                          },
                        },
                      },
                      {
                        name: "FACTORY_MEDIC_MAX_ATTEMPTS",
                        value: "3",
                      },
                      {
                        name: "FACTORY_MEDIC_MAX_CONCURRENT",
                        value: "1",
                      },
                    ],
                    image: "ghcr.io/gwkline/homelab/factory/reviewer:latest",
                    name: "medic",
                    resources: {
                      limits: {
                        cpu: "500m",
                        memory: "512Mi",
                      },
                      requests: {
                        cpu: "100m",
                        memory: "128Mi",
                      },
                    },
                    volumeMounts: [
                      {
                        mountPath: "/tmp",
                        name: "tmp",
                      },
                    ],
                  },
                ],
                serviceAccountName: "factory-reviewer",
              },
            },
          },
        },
        schedule: "41 * * * *",
      },
    },
  ],
  "opencode-auth-secret.yaml": [
    {
      apiVersion: "external-secrets.io/v1",
      kind: "ExternalSecret",
      metadata: {
        name: "factory-opencode-auth",
        namespace: "sandbox",
      },
      spec: {
        data: [
          {
            remoteRef: {
              key: "openrouter/OPENROUTER_API_KEY",
            },
            secretKey: "key",
          },
        ],
        refreshInterval: "1h",
        secretStoreRef: {
          kind: "ClusterSecretStore",
          name: "onepassword",
        },
        target: {
          creationPolicy: "Owner",
          name: "factory-opencode-auth",
          template: {
            data: {
              "auth-b64":
                '{{ dict "openrouter" (dict "type" "api" "key" (.key | trim)) | toJson | b64enc }}',
            },
            engineVersion: "v2",
          },
        },
      },
    },
  ],
  "orchestrator-cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: {
        labels: {
          "factory.gwkline.io/component": "orchestrator",
        },
        name: "factory-orchestrator",
        namespace: "sandbox",
      },
      spec: {
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 3900,
            template: {
              metadata: {
                labels: {
                  "factory.gwkline.io/component": "orchestrator",
                },
              },
              spec: {
                automountServiceAccountToken: true,
                containers: [
                  {
                    env: [
                      {
                        name: "FACTORY_REPO",
                        value: "gwkline/homelab",
                      },
                      {
                        name: "KNOWLEDGE_SEARCH_URL",
                        value:
                          "http://knowledge-retrieval-http.agents.svc.cluster.local:3000/v1/search",
                      },
                      {
                        name: "KNOWLEDGE_TOKEN_FILE",
                        value: "/secrets-knowledge/token",
                      },
                      {
                        name: "KNOWLEDGE_NAMESPACE",
                        value: "homelab-docs",
                      },
                      {
                        name: "WORKER_CMD",
                        value: "opencode run",
                      },
                      {
                        name: "GH_TOKEN",
                        valueFrom: {
                          secretKeyRef: {
                            key: "token",
                            name: "github-token",
                            optional: false,
                          },
                        },
                      },
                    ],
                    image:
                      "ghcr.io/gwkline/homelab/factory/orchestrator:latest",
                    name: "orchestrator",
                    resources: {
                      limits: {
                        cpu: "500m",
                        memory: "512Mi",
                      },
                      requests: {
                        cpu: "100m",
                        memory: "128Mi",
                      },
                    },
                    volumeMounts: [
                      {
                        mountPath: "/tmp",
                        name: "tmp",
                      },
                      {
                        mountPath: "/home/nonroot",
                        name: "home",
                      },
                      {
                        mountPath: "/secrets-knowledge",
                        name: "knowledge-token-for-briefs",
                        readOnly: true,
                      },
                    ],
                  },
                ],
                serviceAccountName: "factory-orchestrator",
                volumes: [
                  {
                    emptyDir: {
                      sizeLimit: "256Mi",
                    },
                    name: "home",
                  },
                  {
                    name: "knowledge-token-for-briefs",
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
                ],
              },
            },
          },
        },
        schedule: "*/10 * * * *",
        suspend: true,
      },
    },
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: {
        name: "factory-orchestrator",
        namespace: "sandbox",
      },
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "Role",
      metadata: {
        name: "factory-orchestrator",
        namespace: "sandbox",
      },
      rules: [
        {
          apiGroups: ["batch"],
          resources: ["jobs"],
          verbs: ["create", "get", "list", "watch"],
        },
        {
          apiGroups: [""],
          resources: ["pods", "pods/log"],
          verbs: ["get", "list", "watch"],
        },
        {
          apiGroups: [""],
          resources: ["pods/exec"],
          verbs: ["create", "get"],
        },
        {
          apiGroups: [""],
          resourceNames: [
            "factory-profile-code-pr",
            "factory-profile-security",
          ],
          resources: ["configmaps"],
          verbs: ["get"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "factory-orchestrator",
        namespace: "sandbox",
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "factory-orchestrator",
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: "factory-orchestrator",
          namespace: "sandbox",
        },
      ],
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-factory-orchestrator",
        namespace: "sandbox",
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
          {
            ports: [
              {
                port: 3000,
                protocol: "TCP",
              },
            ],
            to: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "agents",
                  },
                },
                podSelector: {
                  matchLabels: {
                    app: "knowledge-retrieval",
                  },
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            "factory.gwkline.io/component": "orchestrator",
          },
        },
        policyTypes: ["Ingress", "Egress"],
      },
    },
  ],
  "orchestrator-launchpad-cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: {
        labels: {
          "factory.gwkline.io/component": "orchestrator",
        },
        name: "factory-orchestrator-launchpad",
        namespace: "sandbox",
      },
      spec: {
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 3900,
            template: {
              metadata: {
                labels: {
                  "factory.gwkline.io/component": "orchestrator",
                },
              },
              spec: {
                automountServiceAccountToken: true,
                containers: [
                  {
                    env: [
                      {
                        name: "FACTORY_REPO",
                        value: "gwkline/launchpad",
                      },
                      {
                        name: "KNOWLEDGE_SEARCH_URL",
                        value:
                          "http://knowledge-retrieval-http.agents.svc.cluster.local:3000/v1/search",
                      },
                      {
                        name: "KNOWLEDGE_TOKEN_FILE",
                        value: "/secrets-knowledge/token",
                      },
                      {
                        name: "KNOWLEDGE_NAMESPACE",
                        value: "launchpad-docs",
                      },
                      {
                        name: "WORKER_CMD",
                        value: "opencode run",
                      },
                      {
                        name: "GH_TOKEN",
                        valueFrom: {
                          secretKeyRef: {
                            key: "token",
                            name: "github-token",
                            optional: false,
                          },
                        },
                      },
                    ],
                    image:
                      "ghcr.io/gwkline/homelab/factory/orchestrator:latest",
                    name: "orchestrator",
                    resources: {
                      limits: {
                        cpu: "500m",
                        memory: "512Mi",
                      },
                      requests: {
                        cpu: "100m",
                        memory: "128Mi",
                      },
                    },
                    volumeMounts: [
                      {
                        mountPath: "/secrets-knowledge",
                        name: "knowledge-token-for-briefs",
                        readOnly: true,
                      },
                      {
                        mountPath: "/tmp",
                        name: "tmp",
                      },
                      {
                        mountPath: "/home/nonroot",
                        name: "home",
                      },
                    ],
                  },
                ],
                serviceAccountName: "factory-orchestrator",
                volumes: [
                  {
                    name: "knowledge-token-for-briefs",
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
                    emptyDir: {
                      sizeLimit: "256Mi",
                    },
                    name: "home",
                  },
                ],
              },
            },
          },
        },
        schedule: "7,17,27,37,47,57 * * * *",
        suspend: true,
      },
    },
  ],
  "profile-code-pr.yaml": [
    {
      apiVersion: "v1",
      data: {
        "profile.json": `{
  "name": "code-pr",
  "image": "ghcr.io/gwkline/homelab/factory/worker:latest",
  "serviceAccount": "factory-worker",
  "activeDeadlineSeconds": 3600,
  "backoffLimit": 0,
  "ttlSecondsAfterFinished": 86400,
  "priorityClassName": "homelab-batch",
  "resources": {
    "requests": { "cpu": "500m", "memory": "512Mi", "ephemeral-storage": "2Gi" },
    "limits": { "cpu": "2", "memory": "12Gi", "ephemeral-storage": "16Gi" }
  },
  "workSizeLimit": "12Gi",
  "capabilities": ["git", "node", "rust", "python", "public-https"]
}
`,
      },
      kind: "ConfigMap",
      metadata: {
        labels: {
          "factory.gwkline.io/profile": "code-pr",
        },
        name: "factory-profile-code-pr",
        namespace: "sandbox",
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-factory-worker",
        namespace: "sandbox",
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
            "factory.gwkline.io/profile": "code-pr",
          },
        },
        policyTypes: ["Ingress", "Egress"],
      },
    },
    {
      apiVersion: "v1",
      automountServiceAccountToken: false,
      kind: "ServiceAccount",
      metadata: {
        name: "factory-worker",
        namespace: "sandbox",
      },
    },
  ],
  "profile-security.yaml": [
    {
      apiVersion: "v1",
      data: {
        "profile.json": `{
  "name": "security",
  "image": "ghcr.io/gwkline/homelab/factory/security:latest",
  "serviceAccount": "factory-security",
  "activeDeadlineSeconds": 3600,
  "backoffLimit": 0,
  "ttlSecondsAfterFinished": 86400,
  "priorityClassName": "homelab-batch",
  "resources": {
    "requests": { "cpu": "500m", "memory": "512Mi", "ephemeral-storage": "1Gi" },
    "limits": { "cpu": "2", "memory": "4Gi", "ephemeral-storage": "8Gi" }
  },
  "workSizeLimit": "4Gi",
  "capabilities": ["git", "scanners", "public-https"]
}
`,
      },
      kind: "ConfigMap",
      metadata: {
        labels: {
          "factory.gwkline.io/profile": "security",
        },
        name: "factory-profile-security",
        namespace: "sandbox",
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-factory-security",
        namespace: "sandbox",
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
            "factory.gwkline.io/profile": "security",
          },
        },
        policyTypes: ["Ingress", "Egress"],
      },
    },
    {
      apiVersion: "v1",
      automountServiceAccountToken: false,
      kind: "ServiceAccount",
      metadata: {
        name: "factory-security",
        namespace: "sandbox",
      },
    },
  ],
  "reclaimer-cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: {
        labels: {
          "factory.gwkline.io/component": "reclaimer",
        },
        name: "factory-reclaimer",
        namespace: "sandbox",
      },
      spec: {
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 900,
            template: {
              metadata: {
                labels: {
                  "factory.gwkline.io/profile": "reclaimer",
                },
              },
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    command: ["node", "/orch/reclaimer.mjs"],
                    env: [
                      {
                        name: "FACTORY_REPOS",
                        value: "gwkline/homelab,gwkline/launchpad",
                      },
                      {
                        name: "GH_CONFIG_DIR",
                        value: "/tmp/gh",
                      },
                      {
                        name: "FACTORY_RECLAIM_DRY_RUN",
                        value: "false",
                      },
                      {
                        name: "GH_TOKEN",
                        valueFrom: {
                          secretKeyRef: {
                            key: "token",
                            name: "github-token",
                            optional: false,
                          },
                        },
                      },
                    ],
                    image:
                      "ghcr.io/gwkline/homelab/factory/orchestrator:latest",
                    name: "reclaimer",
                    resources: {
                      limits: {
                        cpu: "500m",
                        memory: "512Mi",
                      },
                      requests: {
                        cpu: "100m",
                        memory: "128Mi",
                      },
                    },
                    volumeMounts: [
                      {
                        mountPath: "/tmp",
                        name: "tmp",
                      },
                    ],
                  },
                ],
                serviceAccountName: "factory-reclaimer",
              },
            },
          },
        },
        schedule: "25 * * * *",
      },
    },
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: {
        name: "factory-reclaimer",
        namespace: "sandbox",
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-factory-reclaimer",
        namespace: "sandbox",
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
            "factory.gwkline.io/profile": "reclaimer",
          },
        },
        policyTypes: ["Ingress", "Egress"],
      },
    },
  ],
  "reviewer-cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: {
        labels: {
          "factory.gwkline.io/component": "reviewer",
        },
        name: "factory-reviewer",
        namespace: "sandbox",
      },
      spec: {
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 900,
            template: {
              metadata: {
                labels: {
                  "factory.gwkline.io/profile": "reviewer",
                },
              },
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    env: [
                      {
                        name: "FACTORY_REPO",
                        value: "gwkline/homelab",
                      },
                      {
                        name: "GH_TOKEN",
                        valueFrom: {
                          secretKeyRef: {
                            key: "token",
                            name: "github-token",
                            optional: false,
                          },
                        },
                      },
                      {
                        name: "FACTORY_REVIEWER_AUTO_MERGE",
                        value: "true",
                      },
                    ],
                    image: "ghcr.io/gwkline/homelab/factory/reviewer:latest",
                    name: "reviewer",
                    resources: {
                      limits: {
                        cpu: "500m",
                        memory: "512Mi",
                      },
                      requests: {
                        cpu: "100m",
                        memory: "128Mi",
                      },
                    },
                    volumeMounts: [
                      {
                        mountPath: "/tmp",
                        name: "tmp",
                      },
                    ],
                  },
                ],
                serviceAccountName: "factory-reviewer",
              },
            },
          },
        },
        schedule: "35,55 * * * *",
      },
    },
    {
      apiVersion: "v1",
      automountServiceAccountToken: false,
      kind: "ServiceAccount",
      metadata: {
        name: "factory-reviewer",
        namespace: "sandbox",
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-factory-reviewer",
        namespace: "sandbox",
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
            "factory.gwkline.io/profile": "reviewer",
          },
        },
        policyTypes: ["Ingress", "Egress"],
      },
    },
  ],
  "reviewer-launchpad-cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: {
        labels: {
          "factory.gwkline.io/component": "reviewer",
        },
        name: "factory-reviewer-launchpad",
        namespace: "sandbox",
      },
      spec: {
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 900,
            template: {
              metadata: {
                labels: {
                  "factory.gwkline.io/profile": "reviewer",
                },
              },
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    env: [
                      {
                        name: "FACTORY_REPO",
                        value: "gwkline/launchpad",
                      },
                      {
                        name: "GH_TOKEN",
                        valueFrom: {
                          secretKeyRef: {
                            key: "token",
                            name: "github-token",
                            optional: false,
                          },
                        },
                      },
                      {
                        name: "FACTORY_REVIEWER_AUTO_MERGE",
                        value: "true",
                      },
                    ],
                    image: "ghcr.io/gwkline/homelab/factory/reviewer:latest",
                    name: "reviewer",
                    resources: {
                      limits: {
                        cpu: "500m",
                        memory: "512Mi",
                      },
                      requests: {
                        cpu: "100m",
                        memory: "128Mi",
                      },
                    },
                    volumeMounts: [
                      {
                        mountPath: "/tmp",
                        name: "tmp",
                      },
                    ],
                  },
                ],
                serviceAccountName: "factory-reviewer",
              },
            },
          },
        },
        schedule: "15,45 * * * *",
      },
    },
  ],
  "security-cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: {
        labels: {
          "factory.gwkline.io/component": "security",
          "factory.gwkline.io/profile": "security",
        },
        name: "factory-security",
        namespace: "sandbox",
      },
      spec: {
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 1800,
            template: {
              metadata: {
                labels: {
                  "factory.gwkline.io/profile": "security",
                },
              },
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    env: [
                      {
                        name: "FACTORY_REPO",
                        value: "gwkline/homelab",
                      },
                      {
                        name: "FACTORY_SECURITY_MODE",
                        value: "nightly",
                      },
                    ],
                    image: "ghcr.io/gwkline/homelab/factory/security:latest",
                    name: "security",
                    resources: {
                      limits: {
                        cpu: "2",
                        memory: "4Gi",
                      },
                      requests: {
                        cpu: "500m",
                        memory: "1Gi",
                      },
                    },
                    volumeMounts: [
                      {
                        mountPath: "/tmp",
                        name: "tmp",
                      },
                      {
                        mountPath: "/home/node",
                        name: "home",
                      },
                      {
                        mountPath: "/task",
                        name: "task",
                      },
                      {
                        mountPath: "/work",
                        name: "work",
                      },
                      {
                        mountPath: "/out",
                        name: "out",
                      },
                    ],
                  },
                ],
                initContainers: [
                  {
                    command: ["/usr/local/bin/prepare"],
                    env: [
                      {
                        name: "FACTORY_REPO",
                        value: "gwkline/homelab",
                      },
                      {
                        name: "GH_TOKEN",
                        valueFrom: {
                          secretKeyRef: {
                            key: "token",
                            name: "github-token",
                            optional: false,
                          },
                        },
                      },
                    ],
                    image: "ghcr.io/gwkline/homelab/factory/security:latest",
                    name: "clone",
                    resources: {
                      limits: {
                        cpu: "1",
                        memory: "1Gi",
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
                    },
                    volumeMounts: [
                      {
                        mountPath: "/tmp",
                        name: "clone-tmp",
                      },
                      {
                        mountPath: "/work",
                        name: "work",
                      },
                    ],
                  },
                ],
                serviceAccountName: "factory-security",
                volumes: [
                  {
                    emptyDir: {
                      sizeLimit: "256Mi",
                    },
                    name: "clone-tmp",
                  },
                  {
                    emptyDir: {
                      sizeLimit: "4Gi",
                    },
                    name: "home",
                  },
                  {
                    emptyDir: {
                      sizeLimit: "64Mi",
                    },
                    name: "task",
                  },
                  {
                    emptyDir: {
                      sizeLimit: "4Gi",
                    },
                    name: "work",
                  },
                  {
                    emptyDir: {
                      sizeLimit: "64Mi",
                    },
                    name: "out",
                  },
                ],
              },
            },
          },
        },
        schedule: "15 */6 * * *",
      },
    },
  ],
  "sweeper-cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: {
        labels: {
          "factory.gwkline.io/component": "sweeper",
        },
        name: "factory-sweeper",
        namespace: "sandbox",
      },
      spec: {
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 900,
            template: {
              metadata: {
                labels: {
                  "factory.gwkline.io/profile": "reviewer",
                },
              },
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    command: [
                      "node",
                      "/app/apps/factory/reviewer/run-sweeper.ts",
                    ],
                    env: [
                      {
                        name: "FACTORY_REPOS",
                        value: "gwkline/homelab,gwkline/launchpad",
                      },
                      {
                        name: "GH_CONFIG_DIR",
                        value: "/tmp/gh",
                      },
                      {
                        name: "FACTORY_SWEEP_DRY_RUN",
                        value: "false",
                      },
                      {
                        name: "GH_TOKEN",
                        valueFrom: {
                          secretKeyRef: {
                            key: "token",
                            name: "github-token",
                            optional: false,
                          },
                        },
                      },
                    ],
                    image: "ghcr.io/gwkline/homelab/factory/reviewer:latest",
                    name: "sweeper",
                    resources: {
                      limits: {
                        cpu: "500m",
                        memory: "512Mi",
                      },
                      requests: {
                        cpu: "100m",
                        memory: "128Mi",
                      },
                    },
                    volumeMounts: [
                      {
                        mountPath: "/tmp",
                        name: "tmp",
                      },
                    ],
                  },
                ],
                serviceAccountName: "factory-reviewer",
              },
            },
          },
        },
        schedule: "48 * * * *",
      },
    },
  ],
} satisfies ManifestBundle;
