import {
  externalSecret,
  kustomization,
  publicInternet,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

const name = "work-ssd-headroom";
const namespace = "agents";
const labels = { app: name };
const metadata = { name, namespace };
const rbac = "rbac.authorization.k8s.io";

export const manifests = {
  "cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata,
      spec: {
        concurrencyPolicy: "Forbid",
        failedJobsHistoryLimit: 3,
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 90,
            backoffLimit: 0,
            template: {
              metadata: {
                labels: {
                  ...labels,
                  "homelab.gwkline.io/ssd-headroom-managed": "true",
                },
              },
              spec: {
                automountServiceAccountToken: true,
                containers: [
                  {
                    env: [
                      {
                        name: "NOTIFY_URL",
                        valueFrom: {
                          secretKeyRef: { key: "url", name: "grafana-ntfy" },
                        },
                      },
                    ],
                    image:
                      "ghcr.io/gwkline/homelab/work-ssd-headroom@sha256:9866521ceb274330fd640805172261a8bf0648aa67cdfa2c61e187cb87a2fa8b",
                    name,
                    resources: {
                      limits: { cpu: "200m", memory: "128Mi" },
                      requests: { cpu: "25m", memory: "48Mi" },
                    },
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ["ALL"] },
                      readOnlyRootFilesystem: true,
                      runAsNonRoot: true,
                      runAsUser: 1000,
                    },
                  },
                ],
                restartPolicy: "Never",
                securityContext: { seccompProfile: { type: "RuntimeDefault" } },
                serviceAccountName: name,
              },
            },
          },
        },
        schedule: "*/10 * * * *",
        startingDeadlineSeconds: 120,
        successfulJobsHistoryLimit: 3,
        suspend: true,
      },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        { includeSelectors: false, pairs: { "app.kubernetes.io/name": name } },
      ],
      namespace,
      resources: [
        "rbac.yaml",
        "netpol.yaml",
        "notify-secret.yaml",
        "cronjob.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        labels: { "homelab.gwkline.io/kube-api-egress": "true" },
        name: "work-ssd-headroom-egress",
        namespace,
      },
      spec: {
        egress: [
          {
            ports: [
              { port: 443, protocol: "TCP" },
              { port: 6443, protocol: "TCP" },
            ],
            to: [
              "10.43.0.1/32",
              "127.0.0.2/32",
              "127.0.0.3/32",
              "127.0.0.4/32",
              "127.0.0.5/32",
            ].map((cidr) => ({ ipBlock: { cidr } })),
          },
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
            ports: [{ port: 8428, protocol: "TCP" }],
            to: [{ podSelector: { matchLabels: { app: "victoriametrics" } } }],
          },
          {
            ports: [{ port: 443, protocol: "TCP" }],
            to: [publicInternet],
          },
        ],
        podSelector: { matchLabels: labels },
        policyTypes: ["Egress"],
      },
    },
  ],
  "notify-secret.yaml": [
    externalSecret("grafana-ntfy", namespace, "ntfy-alerts", ["url"]),
  ],
  "rbac.yaml": [
    { apiVersion: "v1", kind: "ServiceAccount", metadata },
    {
      apiVersion: `${rbac}/v1`,
      kind: "Role",
      metadata,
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
      apiVersion: `${rbac}/v1`,
      kind: "RoleBinding",
      metadata,
      roleRef: { apiGroup: rbac, kind: "Role", name },
      subjects: [{ kind: "ServiceAccount", name, namespace }],
    },
  ],
} satisfies ManifestBundle;
