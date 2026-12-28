import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

export const manifests = {
  "cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: {
        labels: { app: "email-triage" },
        name: "email-triage",
        namespace: "agents",
      },
      spec: {
        concurrencyPolicy: "Forbid",
        failedJobsHistoryLimit: 5,
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 1200,
            template: {
              metadata: { labels: { app: "email-triage" } },
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    args: ["--dry-run"],
                    env: [
                      { name: "GMAIL_TRANSPORT", value: "executor" },
                      {
                        name: "EXECUTOR_URL",
                        value: "http://executor.agents.svc:8080/mcp",
                      },
                      {
                        name: "EXECUTOR_TOKEN",
                        valueFrom: {
                          secretKeyRef: {
                            key: "token",
                            name: "executor-pat",
                            optional: false,
                          },
                        },
                      },
                      {
                        name: "CLASSIFIER_URL",
                        value:
                          "http://email-classifier.email-agent.svc.cluster.local",
                      },
                      { name: "LOG_SINK", value: "stdout" },
                      { name: "RUNS_DIR", value: "/tmp/email-triage-runs" },
                      { name: "TRIAGE_MODE", value: "dry-run" },
                    ],
                    // Digest-pin the signed publish (sigstore policy rejects
                    // unsigned staging digests; bare :latest never moves).
                    image:
                      "ghcr.io/gwkline/homelab/email-triage:latest@sha256:18031dd17bdd5a9873b641ce582ee9634e73f9c3442df267f78d9bc9380bfc02",
                    imagePullPolicy: "Always",
                    name: "triage",
                    resources: {
                      limits: { cpu: "500m", memory: "512Mi" },
                      requests: { cpu: "100m", memory: "128Mi" },
                    },
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ["ALL"] },
                      readOnlyRootFilesystem: true,
                      runAsNonRoot: true,
                      runAsUser: 1000,
                    },
                    volumeMounts: [{ mountPath: "/tmp", name: "tmp" }],
                  },
                ],
                restartPolicy: "Never",
                securityContext: { seccompProfile: { type: "RuntimeDefault" } },
                volumes: [{ emptyDir: { sizeLimit: "128Mi" }, name: "tmp" }],
              },
            },
          },
        },
        schedule: "15 * * * *",
        successfulJobsHistoryLimit: 3,
        suspend: true,
      },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: { "app.kubernetes.io/name": "email-triage" },
        },
      ],
      namespace: "agents",
      resources: ["cronjob.yaml", "netpol.yaml"],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "email-triage-egress", namespace: "agents" },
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
            ports: [{ port: 8080, protocol: "TCP" }],
            to: [
              {
                namespaceSelector: {
                  matchLabels: { "kubernetes.io/metadata.name": "email-agent" },
                },
                podSelector: { matchLabels: { app: "email-classifier" } },
              },
            ],
          },
          {
            ports: [{ port: 4400, protocol: "TCP" }],
            to: [{ podSelector: { matchLabels: { app: "executor" } } }],
          },
        ],
        podSelector: { matchLabels: { app: "email-triage" } },
        policyTypes: ["Egress"],
      },
    },
  ],
} satisfies ManifestBundle;
