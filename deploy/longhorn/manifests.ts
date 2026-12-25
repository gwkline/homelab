import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

export const manifests = {
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: {
            "app.kubernetes.io/name": "longhorn",
          },
        },
      ],
      resources: [
        "namespace.yaml",
        "storageclass.yaml",
        "recurring-jobs.yaml",
        "netpol.yaml",
      ],
    }),
  ],
  "namespace.yaml": [
    {
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        labels: {
          "pod-security.kubernetes.io/enforce": "privileged",
          "pod-security.kubernetes.io/enforce-version": "latest",
        },
        name: "longhorn-system",
      },
    },
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "default-deny-ingress",
        namespace: "longhorn-system",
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
        name: "allow-longhorn-internal",
        namespace: "longhorn-system",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {},
              },
            ],
          },
        ],
        podSelector: {},
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-longhorn-webhooks",
        namespace: "longhorn-system",
      },
      spec: {
        ingress: [
          {
            ports: [
              {
                port: 9500,
                protocol: "TCP",
              },
              {
                port: 9501,
                protocol: "TCP",
              },
              {
                port: 9502,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "longhorn-manager",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
  ],
  "recurring-jobs.yaml": [
    {
      apiVersion: "longhorn.io/v1beta2",
      kind: "RecurringJob",
      metadata: {
        name: "homelab-hourly-snapshot",
        namespace: "longhorn-system",
      },
      spec: {
        concurrency: 2,
        cron: "15 * * * *",
        groups: ["homelab-stateful"],
        name: "homelab-hourly-snapshot",
        retain: 24,
        task: "snapshot",
      },
    },
    {
      apiVersion: "longhorn.io/v1beta2",
      kind: "RecurringJob",
      metadata: {
        name: "homelab-daily-backup",
        namespace: "longhorn-system",
      },
      spec: {
        concurrency: 1,
        cron: "45 2 * * *",
        groups: ["homelab-stateful"],
        name: "homelab-daily-backup",
        retain: 14,
        task: "backup",
      },
    },
    {
      apiVersion: "longhorn.io/v1beta2",
      kind: "RecurringJob",
      metadata: {
        name: "homelab-weekly-trim",
        namespace: "longhorn-system",
      },
      spec: {
        concurrency: 1,
        cron: "0 5 * * 6",
        groups: ["homelab-stateful"],
        name: "homelab-weekly-trim",
        retain: 0,
        task: "filesystem-trim",
      },
    },
  ],
  "storageclass.yaml": [
    {
      allowVolumeExpansion: true,
      apiVersion: "storage.k8s.io/v1",
      kind: "StorageClass",
      metadata: {
        annotations: {
          "storageclass.kubernetes.io/is-default-class": "false",
        },
        name: "longhorn-replicated",
      },
      parameters: {
        dataLocality: "best-effort",
        fsType: "ext4",
        numberOfReplicas: "2",
        recurringJobSelector: '[{"name":"homelab-stateful","isGroup":true}]',
        replicaAutoBalance: "best-effort",
        staleReplicaTimeout: "30",
      },
      provisioner: "driver.longhorn.io",
      reclaimPolicy: "Retain",
      volumeBindingMode: "WaitForFirstConsumer",
    },
  ],
} satisfies ManifestBundle;
