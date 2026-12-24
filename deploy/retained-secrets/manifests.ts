import {
  externalSecret,
  kustomization,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

export const manifests = {
  "kustomization.yaml": [kustomization({ resources: ["panel-auth.yaml"] })],
  "panel-auth.yaml": [
    externalSecret("panel-auth", "agents", "panel-auth", ["users", "tokens"]),
  ],
} satisfies ManifestBundle;
