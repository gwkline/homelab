import type {
  CronJobManifest,
  ManifestBundle,
} from "../../scripts/ci/manifest-schema.ts";

export const canaryNodeTag = "24.22.3-bookworm-slim";
export const canaryNodeImage =
  "docker.io/library/node@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54";
const sandboxJobPolicy = "sandbox-job-admission";

// A pod selected only by default-deny-egress must not reach any target.
const egressCanary = (namespace: string): CronJobManifest => ({
  apiVersion: "batch/v1",
  kind: "CronJob",
  metadata: {
    labels: {
      "app.kubernetes.io/name": "egress-canary",
    },
    name: "egress-canary",
    namespace,
  },
  spec: {
    concurrencyPolicy: "Forbid",
    failedJobsHistoryLimit: 3,
    jobTemplate: {
      metadata: {
        labels: {
          "app.kubernetes.io/name": "egress-canary",
        },
      },
      spec: {
        activeDeadlineSeconds: 120,
        backoffLimit: 0,
        template: {
          metadata: {
            labels: {
              "app.kubernetes.io/name": "egress-canary",
            },
          },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                command: ["node", "/etc/egress-canary/egress-canary.mjs"],
                env: [
                  {
                    name: "TARGETS",
                    value: "1.1.1.1:80 10.43.0.1:443 192.168.1.1:80",
                  },
                ],
                image: canaryNodeImage,
                name: "canary",
                resources: {
                  limits: {
                    memory: "128Mi",
                  },
                  requests: {
                    cpu: "10m",
                    memory: "64Mi",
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
                    mountPath: "/etc/egress-canary",
                    name: "script",
                    readOnly: true,
                  },
                ],
              },
            ],
            enableServiceLinks: false,
            restartPolicy: "Never",
            securityContext: {
              runAsGroup: 65_534,
              runAsNonRoot: true,
              runAsUser: 65_534,
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            volumes: [
              {
                configMap: {
                  name: "egress-canary-script",
                },
                name: "script",
              },
            ],
          },
        },
        ttlSecondsAfterFinished: 86_400,
      },
    },
    schedule: "*/30 * * * *",
    startingDeadlineSeconds: 300,
    successfulJobsHistoryLimit: 1,
  },
});

export const manifests = {
  "egress-canary.yaml": [egressCanary("work")],
  "kube-api-egress.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        labels: {
          "homelab.gwkline.io/kube-api-egress": "true",
        },
        name: "headlamp-kube-api",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 443,
                protocol: "TCP",
              },
              {
                port: 6443,
                protocol: "TCP",
              },
            ],
            to: [
              {
                ipBlock: {
                  cidr: "10.43.0.1/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.2/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.3/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.4/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.5/32",
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "headlamp",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        labels: {
          "homelab.gwkline.io/kube-api-egress": "true",
        },
        name: "pg-primary-kube-api",
        namespace: "database",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 443,
                protocol: "TCP",
              },
              {
                port: 6443,
                protocol: "TCP",
              },
            ],
            to: [
              {
                ipBlock: {
                  cidr: "10.43.0.1/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.2/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.3/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.4/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.5/32",
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            "cnpg.io/cluster": "pg-primary",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        labels: {
          "homelab.gwkline.io/kube-api-egress": "true",
        },
        name: "agents-egress-kube-api",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 443,
                protocol: "TCP",
              },
              {
                port: 6443,
                protocol: "TCP",
              },
            ],
            to: [
              {
                ipBlock: {
                  cidr: "10.43.0.1/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.2/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.3/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.4/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.5/32",
                },
              },
            ],
          },
        ],
        podSelector: {
          matchExpressions: [
            {
              key: "app",
              operator: "In",
              values: [
                "alloy",
                "deployer",
                "kube-state-metrics",
                "console",
                "victoriametrics",
              ],
            },
          ],
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        labels: {
          "homelab.gwkline.io/kube-api-egress": "true",
        },
        name: "hermes-kube-api",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 443,
                protocol: "TCP",
              },
              {
                port: 6443,
                protocol: "TCP",
              },
            ],
            to: [
              {
                ipBlock: {
                  cidr: "10.43.0.1/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.2/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.3/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.4/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.5/32",
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "hermes",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        labels: {
          "homelab.gwkline.io/kube-api-egress": "true",
        },
        name: "t3code-kube-api",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 443,
                protocol: "TCP",
              },
              {
                port: 6443,
                protocol: "TCP",
              },
            ],
            to: [
              {
                ipBlock: {
                  cidr: "10.43.0.1/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.2/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.3/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.4/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.5/32",
                },
              },
            ],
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
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        labels: {
          "homelab.gwkline.io/kube-api-egress": "true",
        },
        name: "factory-orchestrator-kube-api",
        namespace: "sandbox",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 443,
                protocol: "TCP",
              },
              {
                port: 6443,
                protocol: "TCP",
              },
            ],
            to: [
              {
                ipBlock: {
                  cidr: "10.43.0.1/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.2/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.3/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.4/32",
                },
              },
              {
                ipBlock: {
                  cidr: "127.0.0.5/32",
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
        policyTypes: ["Egress"],
      },
    },
  ],
  "kustomization.yaml": [
    {
      apiVersion: "kustomize.config.k8s.io/v1beta1",
      components: ["../../components/labels", "../../../clusters/home/node"],
      configMapGenerator: [
        {
          files: ["egress-canary.mjs"],
          name: "egress-canary-script",
          namespace: "work",
        },
      ],
      kind: "Kustomization",
      resources: [
        "priorityclasses.yaml",
        "networkpolicy.yaml",
        "kube-api-egress.yaml",
        "egress-canary.yaml",
        "sandbox-job-admission.yaml",
      ],
    },
  ],
  "networkpolicy.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "default-deny-ingress",
        namespace: "agents",
      },
      spec: {
        podSelector: {},
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "agents-egress-default",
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
            to: [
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
          matchExpressions: [
            {
              key: "app",
              operator: "NotIn",
              values: [
                "cloudbeaver",
                "console-actions",
                "executor",
                "executor-backup",
                "grafana",
                "headlamp",
                "hermes",
                "knowledge-embedder",
                "knowledge-ingest",
                "knowledge-retrieval",
                "loki-backup",
                "t3code",
                "victoriametrics-backup",
                "write-like-gavin",
              ],
            },
            {
              key: "homelab.gwkline.io/ssd-headroom-managed",
              operator: "NotIn",
              values: ["true"],
            },
            {
              key: "homelab.gwkline.io/backup-alert-delivery",
              operator: "NotIn",
              values: ["true"],
            },
          ],
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "default-deny-ingress",
        namespace: "sandbox",
      },
      spec: {
        podSelector: {},
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "default-deny-ingress",
        namespace: "work",
      },
      spec: {
        podSelector: {},
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "default-deny-egress",
        namespace: "work",
      },
      spec: {
        podSelector: {},
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "work-egress-public-only",
        namespace: "work",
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
          matchExpressions: [
            {
              key: "app.kubernetes.io/name",
              operator: "NotIn",
              values: ["egress-canary"],
            },
          ],
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "default-deny-egress",
        namespace: "sandbox",
      },
      spec: {
        podSelector: {},
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "sandbox-egress-public-only",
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
          matchExpressions: [
            {
              key: "factory.gwkline.io/profile",
              operator: "DoesNotExist",
            },
            {
              key: "factory.gwkline.io/component",
              operator: "NotIn",
              values: ["orchestrator"],
            },
            {
              key: "app.kubernetes.io/name",
              operator: "NotIn",
              values: ["egress-canary"],
            },
          ],
        },
        policyTypes: ["Egress"],
      },
    },
  ],
  "priorityclasses.yaml": [
    {
      apiVersion: "scheduling.k8s.io/v1",
      description:
        "Shared services the rest of the cluster depends on (Postgres, ESO, Tailscale, Loki, VictoriaMetrics, Console).",
      kind: "PriorityClass",
      metadata: {
        name: "homelab-platform",
      },
      value: 100_000,
    },
    {
      apiVersion: "scheduling.k8s.io/v1",
      description: "Retryable batch work (factory Jobs and CronJobs).",
      kind: "PriorityClass",
      metadata: {
        name: "homelab-batch",
      },
      preemptionPolicy: "Never",
      value: -1000,
    },
  ],
  "sandbox-job-admission.yaml": [
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicy",
      metadata: { name: sandboxJobPolicy },
      spec: {
        failurePolicy: "Fail",
        matchConditions: [
          { expression: "request.namespace == 'sandbox'", name: "sandbox" },
          {
            expression: "!('system:masters' in request.userInfo.groups)",
            name: "not-break-glass",
          },
          {
            expression:
              "request.operation != 'UPDATE' || object.spec.template != oldObject.spec.template",
            name: "new-or-changed-template",
          },
        ],
        matchConstraints: {
          resourceRules: [
            {
              apiGroups: ["batch"],
              apiVersions: ["v1"],
              operations: ["CREATE", "UPDATE"],
              resources: ["jobs"],
            },
          ],
        },
        validations: [
          {
            expression: `(!has(variables.pod.hostPID) || !variables.pod.hostPID) &&
(!has(variables.pod.hostIPC) || !variables.pod.hostIPC) &&
(!has(variables.pod.hostNetwork) || !variables.pod.hostNetwork)`,
            message:
              "Sandbox Jobs cannot use hostPID, hostIPC, or hostNetwork.",
          },
          {
            expression: `variables.containers.all(c, !has(c.ports) ||
  c.ports.all(p, !has(p.hostPort) || p.hostPort == 0))`,
            message: "Sandbox Jobs cannot use host ports.",
          },
          {
            expression: `variables.volumes.all(v, has(v.emptyDir) || has(v.configMap) ||
  has(v.downwardAPI) || has(v.projected) || has(v.secret))`,
            message:
              "Sandbox Jobs allow only emptyDir, configMap, downwardAPI, projected, or secret volumes; hostPath is forbidden.",
          },
          {
            expression: `variables.volumes.all(v, !has(v.projected) ||
  v.projected.sources.all(s, has(s.configMap) || has(s.downwardAPI) || has(s.secret)))`,
            message:
              "Sandbox Jobs allow only configMap, downwardAPI, or secret projections; ServiceAccount token projections are forbidden.",
          },
          {
            expression: `variables.containers.all(c, !has(c.volumeMounts) ||
  c.volumeMounts.all(m, !(m.name in variables.secretVolumes) || (has(m.readOnly) && m.readOnly)))`,
            message: "Sandbox Jobs must mount secret volumes read-only.",
          },
          {
            expression: `(!has(variables.pod.serviceAccountName) || variables.pod.serviceAccountName in ['', 'default']) &&
(!has(variables.pod.serviceAccount) || variables.pod.serviceAccount in ['', 'default'])`,
            message: "Sandbox Jobs can use only the default ServiceAccount.",
          },
          {
            expression:
              "has(variables.pod.automountServiceAccountToken) && !variables.pod.automountServiceAccountToken",
            message:
              "Sandbox Jobs must set automountServiceAccountToken: false.",
          },
          {
            expression: `variables.containers.all(c, !has(c.securityContext) ||
  ((!has(c.securityContext.privileged) || !c.securityContext.privileged) &&
   (!has(c.securityContext.allowPrivilegeEscalation) || !c.securityContext.allowPrivilegeEscalation)))`,
            message:
              "Sandbox Jobs cannot use privileged mode or allow privilege escalation.",
          },
          {
            expression: `variables.containers.all(c,
  c.image.matches('^ghcr[.]io/gwkline/homelab/[a-z0-9._/-]+(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$'))`,
            message:
              "Sandbox Jobs must use SHA-256 digest-pinned images from ghcr.io/gwkline/homelab/.",
          },
          {
            expression: `variables.containers.all(c, has(c.resources) && has(c.resources.limits) &&
  'cpu' in c.resources.limits && 'memory' in c.resources.limits &&
  quantity(c.resources.limits['cpu']).compareTo(quantity('0')) > 0 &&
  quantity(c.resources.limits['memory']).compareTo(quantity('0')) > 0)`,
            message:
              "Sandbox Job containers must set positive CPU and memory limits.",
          },
          {
            expression: `variables.containers.all(c, !has(c.resources) || !has(c.resources.limits) ||
  (!('cpu' in c.resources.limits) || quantity(c.resources.limits['cpu']).compareTo(quantity('4')) <= 0) &&
  (!('memory' in c.resources.limits) || quantity(c.resources.limits['memory']).compareTo(quantity('8Gi')) <= 0))`,
            message:
              "Sandbox Job container limits cannot exceed 4 CPU or 8 GiB of memory.",
          },
        ],
        variables: [
          { expression: "object.spec.template.spec", name: "pod" },
          {
            expression:
              "variables.pod.containers + variables.pod.?initContainers.orValue([])",
            name: "containers",
          },
          { expression: "variables.pod.?volumes.orValue([])", name: "volumes" },
          {
            expression: `variables.volumes.filter(v, has(v.secret) ||
  (has(v.projected) && v.projected.sources.exists(s, has(s.secret)))).map(v, v.name)`,
            name: "secretVolumes",
          },
        ],
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "ValidatingAdmissionPolicyBinding",
      metadata: { name: sandboxJobPolicy },
      spec: {
        policyName: sandboxJobPolicy,
        validationActions: ["Deny"],
      },
    },
  ],
} satisfies ManifestBundle;
