import {
  dnsEgress,
  kustomization,
  publicInternet,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

const runnerNamespace = "arc-runners";

export const manifests = {
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: { "app.kubernetes.io/name": "github-runners" },
        },
      ],
      resources: ["namespace.yaml", "netpol.yaml"],
    }),
  ],
  "namespace.yaml": [
    {
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        labels: {
          "pod-security.kubernetes.io/enforce": "restricted",
          "pod-security.kubernetes.io/enforce-version": "latest",
        },
        name: "arc-systems",
      },
    },
    {
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        labels: {
          "pod-security.kubernetes.io/audit": "restricted",
          "pod-security.kubernetes.io/enforce": "privileged",
          "pod-security.kubernetes.io/enforce-version": "latest",
          "pod-security.kubernetes.io/warn": "restricted",
        },
        name: runnerNamespace,
      },
    },
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "runners-public-only", namespace: runnerNamespace },
      spec: {
        egress: [dnsEgress, { to: [publicInternet] }],
        podSelector: {},
        policyTypes: ["Ingress", "Egress"],
      },
    },
  ],
} satisfies ManifestBundle;
