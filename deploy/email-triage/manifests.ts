import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";
import { monitorManifests, triageHealthClaim } from "./monitor-manifests.ts";

export const triageStatePath = "/var/lib/triage";
export const triageMaxPerRun = "16";
const triageHealthPath = "/var/lib/triage-health";
export const triageClaim = "email-triage-state";
const triageStorageClass = "email-triage-private";
export const triageImageRepository = "ghcr.io/gwkline/homelab/email-triage";
const legacyImageDigest =
  "18031dd17bdd5a9873b641ce582ee9634e73f9c3442df267f78d9bc9380bfc02";
export const legacyTriageImage = `${triageImageRepository}@sha256:${legacyImageDigest}`;

export const manifests = {
  ...monitorManifests,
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
            backoffLimit: 0,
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
                          "http://email-classifier.email-agent.svc.cluster.local/predict",
                      },
                      { name: "EMAIL_CLASSIFIER_WORKERS", value: "1" },
                      { name: "LOG_SINK", value: "stdout" },
                      { name: "MAX_PER_RUN", value: triageMaxPerRun },
                      { name: "RUNS_DIR", value: `${triageStatePath}/runs` },
                      { name: "TRIAGE_HEALTH_DIR", value: triageHealthPath },
                      { name: "TRIAGE_MODE", value: "dry-run" },
                      {
                        name: "TRIAGE_PERSONAL_ACCOUNT",
                        valueFrom: {
                          secretKeyRef: {
                            key: "email",
                            name: "email-triage-scope",
                          },
                        },
                      },
                      {
                        name: "TRIAGE_PERSONAL_ACCOUNT_ID",
                        valueFrom: {
                          secretKeyRef: {
                            key: "account-id",
                            name: "email-triage-scope",
                          },
                        },
                      },
                      {
                        name: "TRIAGE_PERSONAL_ONLY",
                        valueFrom: {
                          secretKeyRef: {
                            key: "personal-only",
                            name: "email-triage-scope",
                          },
                        },
                      },
                      { name: "TRIAGE_STATE_DIR", value: triageStatePath },
                    ],
                    image: legacyTriageImage,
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
                    volumeMounts: [
                      { mountPath: "/tmp", name: "tmp" },
                      { mountPath: triageStatePath, name: "state" },
                      { mountPath: triageHealthPath, name: "health" },
                    ],
                  },
                ],
                restartPolicy: "Never",
                securityContext: {
                  fsGroup: 1000,
                  fsGroupChangePolicy: "OnRootMismatch",
                  seccompProfile: { type: "RuntimeDefault" },
                },
                volumes: [
                  { emptyDir: { sizeLimit: "128Mi" }, name: "tmp" },
                  {
                    name: "state",
                    persistentVolumeClaim: { claimName: triageClaim },
                  },
                  {
                    name: "health",
                    persistentVolumeClaim: { claimName: triageHealthClaim },
                  },
                ],
              },
            },
          },
        },
        schedule: "15 * * * *",
        startingDeadlineSeconds: 900,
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
      resources: [
        "cronjob.yaml",
        "netpol.yaml",
        "storageclass.yaml",
        "pvc.yaml",
        "health.yaml",
      ],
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
  "pvc.yaml": [
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: { name: triageClaim, namespace: "agents" },
      spec: {
        accessModes: ["ReadWriteMany"],
        resources: { requests: { storage: "1Gi" } },
        storageClassName: triageStorageClass,
      },
    },
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: { name: triageHealthClaim, namespace: "agents" },
      spec: {
        accessModes: ["ReadWriteMany"],
        resources: { requests: { storage: "1Gi" } },
        storageClassName: triageStorageClass,
      },
    },
  ],
  "storageclass.yaml": [
    {
      allowVolumeExpansion: true,
      apiVersion: "storage.k8s.io/v1",
      kind: "StorageClass",
      metadata: { name: triageStorageClass },
      parameters: {
        diskSelector: "homelab-approved",
        fsType: "ext4",
        numberOfReplicas: "2",
        replicaDiskSoftAntiAffinity: "disabled",
        replicaSoftAntiAffinity: "disabled",
      },
      provisioner: "driver.longhorn.io",
      reclaimPolicy: "Retain",
      volumeBindingMode: "WaitForFirstConsumer",
    },
  ],
} satisfies ManifestBundle;
