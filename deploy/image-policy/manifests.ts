import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

export const manifests = {
  "clusterimagepolicy.yaml": [
    {
      apiVersion: "policy.sigstore.dev/v1beta1",
      kind: "ClusterImagePolicy",
      metadata: { name: "homelab-images" },
      spec: {
        authorities: [
          {
            ctlog: { url: "https://rekor.sigstore.dev" },
            keyless: {
              // Extend this list, never widen it, when a new workflow signs.
              identities: [
                {
                  issuer: "https://token.actions.githubusercontent.com",
                  subject:
                    "https://github.com/gwkline/homelab/.github/workflows/ci.yaml@refs/heads/main",
                },
                {
                  issuer: "https://token.actions.githubusercontent.com",
                  subject:
                    "https://github.com/gwkline/homelab/.github/workflows/release.yaml@refs/heads/main",
                },
              ],
              url: "https://fulcio.sigstore.dev",
            },
          },
        ],
        images: [{ glob: "ghcr.io/gwkline/homelab/**" }],
      },
    },
  ],
  "kustomization.yaml": [
    kustomization({ resources: ["clusterimagepolicy.yaml"] }),
  ],
} satisfies ManifestBundle;
