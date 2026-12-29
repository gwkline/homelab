import {
  externalSecret,
  kustomization,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

export const manifests = {
  "github-token.yaml": [
    externalSecret("github-token", "agents", "github-readonly", ["token"]),
    externalSecret("github-token", "sandbox", "github-readonly", ["token"]),
  ],
  "kustomization.yaml": [
    kustomization({
      resources: [
        "secretstore.yaml",
        "github-token.yaml",
        "work-github-token.yaml",
      ],
    }),
  ],
  "secretstore.yaml": [
    {
      apiVersion: "external-secrets.io/v1",
      kind: "ClusterSecretStore",
      metadata: { name: "onepassword" },
      spec: {
        conditions: [
          {
            namespaces: [
              "agents",
              "backup",
              "database",
              "sandbox",
              "tailscale",
              "work",
            ],
          },
        ],
        provider: {
          onepasswordSDK: {
            auth: {
              serviceAccountSecretRef: {
                key: "token",
                name: "onepassword-service-account",
                namespace: "external-secrets",
              },
            },
            cache: { maxSize: 128, ttl: "15m" },
            vault: "homelab",
          },
        },
      },
    },
  ],
  "work-github-token.yaml": [
    externalSecret("work-github-token", "work", "work-github-writer", [
      "token",
      "repos",
    ]),
  ],
} satisfies ManifestBundle;
