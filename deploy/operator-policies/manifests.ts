import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

const policy = {
  apiVersion: "networking.k8s.io/v1",
  kind: "NetworkPolicy",
} as const;
const policyTypes = ["Ingress"] as const;

const denyIngress = (namespace: string) => ({
  ...policy,
  metadata: { name: "default-deny-ingress", namespace },
  spec: { podSelector: {}, policyTypes },
});

const allowWebhook = (
  namespace: string,
  matchLabels: Readonly<Record<string, string>>,
  port: number
) => ({
  ...policy,
  metadata: { name: "allow-webhook", namespace },
  spec: {
    ingress: [{ ports: [{ port, protocol: "TCP" as const }] }],
    podSelector: { matchLabels },
    policyTypes,
  },
});

export const manifests = {
  "kustomization.yaml": [kustomization({ resources: ["netpol.yaml"] })],
  "netpol.yaml": [
    denyIngress("external-secrets"),
    allowWebhook(
      "external-secrets",
      { "app.kubernetes.io/name": "external-secrets-webhook" },
      10_250
    ),
    denyIngress("cnpg-system"),
    allowWebhook(
      "cnpg-system",
      { "app.kubernetes.io/name": "cloudnative-pg" },
      9443
    ),
    denyIngress("cosign-system"),
    allowWebhook(
      "cosign-system",
      { "control-plane": "policy-controller-webhook" },
      8443
    ),
    denyIngress("default"),
  ],
} satisfies ManifestBundle;
