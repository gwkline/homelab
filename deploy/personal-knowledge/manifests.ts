import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

const namespace = "backup";

export const manifests: ManifestBundle = {
  "cronjob-knowledge-personal-publish.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: { name: "knowledge-personal-publish", namespace },
      spec: {
        concurrencyPolicy: "Forbid",
        failedJobsHistoryLimit: 3,
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 1800,
            backoffLimit: 1,
            template: {
              metadata: { labels: { app: "knowledge-personal-publish" } },
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    command: ["/usr/local/bin/knowledge", "personal-publish"],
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
                      {
                        name: "KNOWLEDGE_PUBLISH_ROOT",
                        value: "/corpus",
                      },
                      {
                        name: "KNOWLEDGE_PUBLISH_NAMESPACE",
                        value: "personal",
                      },
                      {
                        name: "KNOWLEDGE_PUBLISH_SOURCE_ID",
                        value: "personal",
                      },
                    ],
                    image: "ghcr.io/gwkline/homelab/knowledge:latest",
                    imagePullPolicy: "Always",
                    name: "knowledge-personal-publish",
                    resources: {
                      limits: { memory: "512Mi" },
                      requests: { cpu: "50m", memory: "128Mi" },
                    },
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ["ALL"] },
                      readOnlyRootFilesystem: true,
                      runAsGroup: 1000,
                      runAsNonRoot: true,
                      runAsUser: 1000,
                    },
                    volumeMounts: [
                      {
                        mountPath: "/corpus",
                        name: "corpus",
                      },
                      {
                        mountPath: "/secrets",
                        name: "knowledge-token",
                        readOnly: true,
                      },
                      { mountPath: "/tmp", name: "tmp" },
                    ],
                  },
                ],
                initContainers: [
                  {
                    args: [
                      "mkdir -p /corpus/corpus /corpus/raw/imessage && chown -R 1000:1000 /corpus",
                    ],
                    command: ["/bin/sh", "-c"],
                    image: "ghcr.io/gwkline/homelab/knowledge:latest",
                    imagePullPolicy: "Always",
                    name: "prepare-corpus",
                    resources: {
                      limits: { memory: "64Mi" },
                      requests: { cpu: "10m", memory: "16Mi" },
                    },
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ["ALL"] },
                      runAsNonRoot: false,
                      runAsUser: 0,
                    },
                    volumeMounts: [{ mountPath: "/corpus", name: "corpus" }],
                  },
                ],
                nodeSelector: { "kubernetes.io/hostname": "gkline-desktop" },
                restartPolicy: "Never",
                securityContext: {
                  fsGroup: 1000,
                  seccompProfile: { type: "RuntimeDefault" },
                },
                volumes: [
                  {
                    hostPath: {
                      path: "/srv/nas/files/personal-knowledge",
                      type: "DirectoryOrCreate",
                    },
                    name: "corpus",
                  },
                  {
                    name: "knowledge-token",
                    secret: {
                      items: [{ key: "token", path: "token" }],
                      secretName: "knowledge-api-token",
                    },
                  },
                  {
                    emptyDir: { sizeLimit: "64Mi" },
                    name: "tmp",
                  },
                ],
              },
            },
          },
        },
        schedule: "36 8 * * *",
        startingDeadlineSeconds: 300,
        successfulJobsHistoryLimit: 1,
        timeZone: "America/New_York",
      },
    },
  ],
  "externalsecret.yaml": [
    {
      apiVersion: "external-secrets.io/v1",
      kind: "ExternalSecret",
      metadata: { name: "knowledge-api-token", namespace },
      spec: {
        data: [
          {
            remoteRef: { key: "knowledge-api-token/token" },
            secretKey: "token",
          },
        ],
        refreshInterval: "24h",
        secretStoreRef: { kind: "ClusterSecretStore", name: "onepassword" },
        target: {
          creationPolicy: "Owner",
          name: "knowledge-api-token",
          template: {
            data: { token: "{{ .token | trim }}" },
            engineVersion: "v2",
          },
        },
      },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: { "app.kubernetes.io/name": "personal-knowledge" },
        },
      ],
      namespace,
      resources: [
        "cronjob-knowledge-personal-publish.yaml",
        "externalsecret.yaml",
        "netpol.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "knowledge-personal-publish-egress", namespace },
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
                  matchLabels: {
                    "kubernetes.io/metadata.name": "kube-system",
                  },
                },
                podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
              },
            ],
          },
          {
            ports: [{ port: 3100, protocol: "TCP" }],
            to: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "agents",
                  },
                },
                podSelector: {
                  matchLabels: { app: "knowledge-ingest" },
                },
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: { app: "knowledge-personal-publish" },
        },
        policyTypes: ["Egress"],
      },
    },
  ],
};
