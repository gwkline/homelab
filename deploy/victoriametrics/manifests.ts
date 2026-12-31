import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";
import {
  observabilityBackup,
  observabilityFailover,
} from "../../scripts/ci/observability-backup.ts";
import {
  backupEvaluationMinutes,
  backupSchedules,
  photosBackupSchedules,
  staleScheduleForMinutes,
} from "./backup-schedules.ts";

// renovate: datasource=docker depName=registry.k8s.io/kube-state-metrics/kube-state-metrics
export const kubeStateMetricsImage =
  "registry.k8s.io/kube-state-metrics/kube-state-metrics:v2.20.0@sha256:42cfe3723a5f058171c627537fb57a3ea0f26e4380fa18555a95cb1a1b4cfc5b";

// renovate: datasource=docker depName=victoriametrics/victoria-metrics
export const victoriaMetricsImage =
  "victoriametrics/victoria-metrics:v1.156.0@sha256:da8a90ac0912f16589be2b96a6441a2fca4bca415c83783d972d92e3b5b66970";

// renovate: datasource=docker depName=victoriametrics/vmalert
export const vmAlertImage =
  "victoriametrics/vmalert:v1.156.0@sha256:4fea7d1a888d4db4ff18804434ef0f3ca8eb6482e289c50d32001c2db218287c";

// renovate: datasource=docker depName=quay.io/prometheus/node-exporter
const nodeExporterImage =
  "quay.io/prometheus/node-exporter:v1.11.1@sha256:0f422f62c15f154af8d8572b23d623aebfb10cec73a5c654d18f911f3f9df241";
const nodeExporterName = "node-exporter";
const nodeExporterNamespace = "node-metrics";
const nodeExporterApp = { app: nodeExporterName };
const nodeExporterNamespaceSelector = {
  matchLabels: { "kubernetes.io/metadata.name": nodeExporterNamespace },
};
const victoriaMetricsApp = { app: "victoriametrics" };
const nodeExporterPort = { port: 9100, protocol: "TCP" } as const;
const rootFilesystem = '{job="node-exporter",mountpoint="/"}';
const rootAvailable = `node_filesystem_avail_bytes${rootFilesystem}`;
const rootSize = `(node_filesystem_size_bytes${rootFilesystem} > 0)`;
const exporterUp = 'up{job="node-exporter"}';

const metricsUrl = "http://victoriametrics.agents.svc:8428";
const backupAlertApp = { app: "backup-alerts" };
const backupNamespaces = [...new Set(backupSchedules.map(([ns]) => ns))].join(
  "|"
);
const backupJobs = [
  ...new Set(
    [...backupSchedules, ...photosBackupSchedules].map(([, name]) => name)
  ),
].join("|");
const photosBackupFilter = `{namespace="photos",cronjob=~"${photosBackupSchedules
  .map(([, name]) => name)
  .join("|")}"}`;
const activeSchedule = (selector: string) =>
  `kube_cronjob_spec_suspend${selector} == 0`;
const scheduleStale = (
  [namespace, cronjob, maxAge]: readonly [string, string, number],
  optIn = false
) => {
  const schedule = `{namespace="${namespace}",cronjob="${cronjob}"}`;
  const overdue = `time() - (
            kube_cronjob_status_last_successful_time${schedule}
            or on (namespace, cronjob) kube_cronjob_created${schedule}
          ) > ${maxAge}`;
  const expr = optIn
    ? `(${overdue})
          and on (namespace, cronjob) (${activeSchedule(schedule)})`
    : `${overdue}
          or absent(kube_cronjob_created${schedule})
          and on () (up{job="kube-state-metrics"} == 1)`;
  return `      - alert: BackupScheduleStale
        expr: >-
          ${expr}
        for: ${staleScheduleForMinutes}m
        annotations:
          summary: "${namespace}/${cronjob} is ${optIn ? "overdue" : "missing or overdue"}"`;
};

const backupRules = `groups:
  - name: backup-resilience
    interval: ${backupEvaluationMinutes}m
    rules:
      - alert: BackupMetricsSourceDown
        expr: min(up{job="kube-state-metrics"}) != 1 or absent(up{job="kube-state-metrics"})
        for: 0m
        annotations:
          summary: "Backup schedule metrics are unavailable"
${backupSchedules.map((schedule) => scheduleStale(schedule)).join("\n")}
${photosBackupSchedules.map((schedule) => scheduleStale(schedule, true)).join("\n")}
      - alert: LatestBackupJobFailed
        expr: >-
          max by (namespace, cronjob) (
            label_replace(
              (kube_job_created and on (namespace, job_name) (kube_job_failed{condition="true"} == 1))
              * on (namespace, job_name) group_left (owner_name)
              kube_job_owner{owner_kind="CronJob",owner_is_controller="true",owner_name=~"${backupJobs}"},
              "cronjob", "$1", "owner_name", "(.*)"
            )
          ) > on (namespace, cronjob) (
            kube_cronjob_status_last_successful_time{namespace=~"${backupNamespaces}"}
            or on (namespace, cronjob) kube_cronjob_created{namespace=~"${backupNamespaces}"}
            or (
              (
                kube_cronjob_status_last_successful_time${photosBackupFilter}
                or on (namespace, cronjob) kube_cronjob_created${photosBackupFilter}
              )
              and on (namespace, cronjob) (${activeSchedule(photosBackupFilter)})
            )
          )
        annotations:
          summary: "{{ $labels.namespace }}/{{ $labels.cronjob }} failed since its last success"
`;

const operationalRules = `groups:
  - name: homelab-operations
    interval: 1m
    rules:
      - alert: NodeRootFilesystemNearlyFull
        expr: >-
          (max by (node) (100 * (1 - ${rootAvailable} / ${rootSize})) >= 90)
          and on (node) (${exporterUp} == 1)
        for: 15m
        annotations:
          summary: "{{ $labels.node }} root filesystem is at least 90% used"
      - alert: NodeRootFilesystemLowHeadroom
        expr: >-
          max by (node) ((${rootAvailable} < 18e9) and ${rootSize})
          and on (node) (${exporterUp} == 1)
        for: 2m
        annotations:
          summary: "{{ $labels.node }} root filesystem has less than 18 GB available"
      - alert: NodeRootFilesystemMetricsDown
        expr: >-
          max by (node) (
            (${exporterUp} == 0)
            or absent(${exporterUp})
            or ((${exporterUp} == 1) unless on (node) (${rootAvailable} and ${rootSize}))
            or (
              (kube_node_info{job="kube-state-metrics"} and on () (up{job="kube-state-metrics"} == 1))
              unless on (node) (${exporterUp} == 1)
            )
          )
        for: 15m
        annotations:
          summary: "VictoriaMetrics cannot read the node root filesystem metrics{{ if $labels.node }} for {{ $labels.node }}{{ end }}"
      - alert: KnowledgeBacklogDeep
        expr: knowledge_backlog_depth{job="knowledge-ingest"} > 100
        for: 15m
        annotations:
          summary: "The Knowledge personal backlog has more than 100 items awaiting completion"
      - alert: KnowledgeBacklogDrainStale
        expr: >-
          (knowledge_backlog_depth{job="knowledge-ingest"} > 0)
          and (time() - knowledge_backlog_oldest_outstanding_timestamp_seconds{job="knowledge-ingest"} > 86400)
          and (time() - knowledge_backlog_last_success_timestamp_seconds{job="knowledge-ingest"} > 86400)
        for: 15m
        annotations:
          summary: "The Knowledge personal backlog has had work waiting and no successful completion for over 24 hours"
      - alert: KnowledgeBacklogMetricsDown
        expr: max(up{job="knowledge-ingest"}) == 0 or absent(up{job="knowledge-ingest"})
        for: 15m
        annotations:
          summary: "VictoriaMetrics cannot scrape Knowledge backlog metrics"
      - alert: ImageAdmissionWebhookDeploymentUnavailable
        expr: >-
          (
            max by (namespace, deployment) (kube_deployment_status_replicas_available{namespace="cosign-system",deployment="policy-controller-webhook"}) == 0
            or absent(kube_deployment_status_replicas_available{namespace="cosign-system",deployment="policy-controller-webhook"})
          ) and on () (up{job="kube-state-metrics"} == 1)
        for: 5m
        annotations:
          summary: "The image admission webhook Deployment is missing or has no available replicas"
`;

export const manifests = {
  "backup-alerts.yaml": [
    {
      apiVersion: "v1",
      data: { "backup.yaml": backupRules, "operations.yaml": operationalRules },
      kind: "ConfigMap",
      metadata: { name: "backup-alert-rules", namespace: "agents" },
    },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: "backup-alerts", namespace: "agents" },
      spec: {
        replicas: 1,
        selector: { matchLabels: backupAlertApp },
        strategy: { type: "Recreate" },
        template: {
          metadata: { labels: backupAlertApp },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                args: [
                  "-rule=/rules/*/*.yaml",
                  "-configCheckInterval=1m",
                  `-datasource.url=${metricsUrl}`,
                  `-remoteRead.url=${metricsUrl}`,
                  `-remoteWrite.url=${metricsUrl}`,
                  "-notifier.blackhole",
                ],
                image: vmAlertImage,
                name: "vmalert",
                resources: {
                  limits: { memory: "128Mi" },
                  requests: { cpu: "10m", memory: "32Mi" },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                  readOnlyRootFilesystem: true,
                  runAsGroup: 65_534,
                  runAsNonRoot: true,
                  runAsUser: 65_534,
                },
                volumeMounts: [
                  { mountPath: "/rules/backup", name: "rules", readOnly: true },
                  {
                    mountPath: "/rules/email-triage",
                    name: "email-triage-rules",
                    readOnly: true,
                  },
                ],
              },
            ],
            securityContext: { seccompProfile: { type: "RuntimeDefault" } },
            volumes: [
              { configMap: { name: "backup-alert-rules" }, name: "rules" },
              {
                configMap: { name: "email-triage-alert-rules", optional: true },
                name: "email-triage-rules",
              },
            ],
          },
        },
      },
    },
  ],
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
        "node-exporter.yaml",
        "backup-alerts.yaml",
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
        name: "victoriametrics-egress-node-exporter",
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [nodeExporterPort],
            to: [
              {
                namespaceSelector: nodeExporterNamespaceSelector,
                podSelector: { matchLabels: nodeExporterApp },
              },
            ],
          },
        ],
        podSelector: { matchLabels: victoriaMetricsApp },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-backup-alerts-to-victoriametrics",
        namespace: "agents",
      },
      spec: {
        ingress: [
          {
            from: [{ podSelector: { matchLabels: backupAlertApp } }],
            ports: [{ port: 8428, protocol: "TCP" }],
          },
        ],
        podSelector: { matchLabels: { app: "victoriametrics" } },
        policyTypes: ["Ingress"],
      },
    },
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
              { podSelector: { matchLabels: { app: "work-ssd-headroom" } } },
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
  "node-exporter.yaml": [
    {
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        labels: {
          "pod-security.kubernetes.io/audit": "baseline",
          "pod-security.kubernetes.io/enforce": "privileged",
          "pod-security.kubernetes.io/warn": "baseline",
        },
        name: nodeExporterNamespace,
      },
    },
    {
      apiVersion: "apps/v1",
      kind: "DaemonSet",
      metadata: { name: nodeExporterName, namespace: nodeExporterNamespace },
      spec: {
        selector: { matchLabels: nodeExporterApp },
        template: {
          metadata: { labels: nodeExporterApp },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                args: [
                  "--collector.disable-defaults",
                  "--collector.filesystem",
                  "--collector.filesystem.mount-points-exclude=^/.+",
                  "--collector.filesystem.fs-types-exclude=^(autofs|binfmt_misc|bpf|cgroup2?|configfs|debugfs|devpts|devtmpfs|fusectl|hugetlbfs|iso9660|mqueue|nsfs|proc|procfs|pstore|rpc_pipefs|securityfs|selinuxfs|squashfs|erofs|sysfs|tracefs)$",
                  "--path.procfs=/host/proc",
                  "--path.rootfs=/host",
                  "--web.disable-exporter-metrics",
                ],
                image: nodeExporterImage,
                name: nodeExporterName,
                ports: [
                  { containerPort: nodeExporterPort.port, name: "metrics" },
                ],
                resources: {
                  limits: { memory: "64Mi" },
                  requests: { cpu: "10m", memory: "24Mi" },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                  privileged: false,
                  readOnlyRootFilesystem: true,
                  runAsGroup: 65_534,
                  runAsNonRoot: true,
                  runAsUser: 65_534,
                },
                volumeMounts: [
                  {
                    mountPath: "/host",
                    name: "rootfs",
                    readOnly: true,
                    recursiveReadOnly: "Enabled",
                  },
                ],
              },
            ],
            nodeSelector: { "kubernetes.io/os": "linux" },
            securityContext: { seccompProfile: { type: "RuntimeDefault" } },
            tolerations: [
              {
                effect: "NoSchedule",
                key: "node-role.kubernetes.io/control-plane",
                operator: "Exists",
              },
              {
                effect: "NoSchedule",
                key: "node-role.kubernetes.io/master",
                operator: "Exists",
              },
            ],
            volumes: [
              { hostPath: { path: "/", type: "Directory" }, name: "rootfs" },
            ],
          },
        },
        updateStrategy: { type: "RollingUpdate" },
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-victoriametrics-to-node-exporter",
        namespace: nodeExporterNamespace,
      },
      spec: {
        ingress: [
          {
            from: [
              {
                namespaceSelector: {
                  matchLabels: { "kubernetes.io/metadata.name": "agents" },
                },
                podSelector: { matchLabels: victoriaMetricsApp },
              },
            ],
            ports: [nodeExporterPort],
          },
        ],
        podSelector: { matchLabels: nodeExporterApp },
        policyTypes: ["Ingress", "Egress"],
      },
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "Role",
      metadata: {
        name: "node-exporter-discovery",
        namespace: nodeExporterNamespace,
      },
      rules: [
        { apiGroups: [""], resources: ["pods"], verbs: ["list", "watch"] },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: {
        name: "node-exporter-discovery",
        namespace: nodeExporterNamespace,
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "node-exporter-discovery",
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

  - job_name: node-exporter
    kubernetes_sd_configs:
      - role: pod
        namespaces:
          names: ["${nodeExporterNamespace}"]
    relabel_configs:
      - source_labels: [__meta_kubernetes_pod_label_app, __meta_kubernetes_pod_container_port_name]
        regex: "${nodeExporterName};metrics"
        action: keep
      - source_labels: [__meta_kubernetes_pod_node_name]
        target_label: node
      - source_labels: [__meta_kubernetes_pod_node_name]
        target_label: instance
    metric_relabel_configs:
      - source_labels: [__name__]
        regex: "node_filesystem_(avail|size)_bytes"
        action: keep

  - job_name: knowledge-ingest
    metrics_path: /metrics
    static_configs:
      - targets: ["knowledge-ingest.agents.svc:3100"]

  - job_name: email-triage-health
    static_configs:
      - targets: ["email-triage-health.agents.svc:9100"]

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
                  "-promscrape.configCheckInterval=1m",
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
