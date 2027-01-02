import {
  externalSecret,
  kustomization,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

const namespace = "tailscale";

const coreProxyClass = "homelab-core-standalone";
export const ingressProxyGroup = "homelab-ingress";
export const proxyClassAnnotation = "tailscale.com/proxy-class";
export const proxyGroupAnnotation = "tailscale.com/proxy-group";

export const coreIngressAnnotations = {
  [proxyClassAnnotation]: coreProxyClass,
  "tailscale.com/tags": "tag:k8s-operator",
};

export const consoleIngressProxyLabels = (profile: "standalone" | "ha") =>
  profile === "ha"
    ? {
        "tailscale.com/parent-resource": ingressProxyGroup,
        "tailscale.com/parent-resource-type": "proxygroup",
      }
    : {
        "tailscale.com/parent-resource": "console",
        "tailscale.com/parent-resource-ns": "agents",
        "tailscale.com/parent-resource-type": "ingress",
      };

export const manifests = {
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: { "app.kubernetes.io/name": "tailscale" },
        },
      ],
      resources: ["namespace.yaml", "operator-oauth.yaml", "netpol.yaml"],
    }),
  ],
  "namespace.yaml": [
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
        name: namespace,
      },
    },
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "default-deny-ingress", namespace },
      spec: { podSelector: {}, policyTypes: ["Ingress"] },
    },
  ],
  "operator-oauth.yaml": [
    externalSecret("operator-oauth", namespace, "tailscale-operator-oauth", [
      "client_id",
      "client_secret",
    ]),
  ],
} satisfies ManifestBundle;
