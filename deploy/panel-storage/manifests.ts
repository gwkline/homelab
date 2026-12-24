import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

export const manifests = {
  "kustomization.yaml": [kustomization({ resources: ["stats-pvc.yaml"] })],
  "stats-pvc.yaml": [
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: { name: "panel-stats", namespace: "agents" },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: { requests: { storage: "1Gi" } },
      },
    },
  ],
} satisfies ManifestBundle;
