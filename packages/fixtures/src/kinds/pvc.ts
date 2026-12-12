import type { PersistentVolumeClaim } from "@homelab/domain/pvc";

import { VOLUMES } from "../catalog.ts";
import type { FixtureVolume } from "../types.ts";

const GIB = 1_073_741_824;

// The claims behind the catalog's volumes, projected exactly as the console's
// decoder projects a live object: the local-path StorageClass every workload
// on this cluster uses, a bound claim with capacity equal to its request, and
// the Filesystem mode the API defaults to. The bound volume name is derived
// from the claim name so the fixture stays byte-identical across runs.
const claimOf = (volume: FixtureVolume): PersistentVolumeClaim => {
  const bytes = volume.capacityGiB * GIB;
  return {
    accessModes: [volume.readOnly ? "ReadOnlyMany" : "ReadWriteOnce"],
    capacityBytes: bytes,
    created: "2026-11-19T18:24:07Z",
    name: volume.name,
    namespace: volume.namespace,
    phase: "Bound",
    requestedBytes: bytes,
    storageClass: "local-path",
    volumeMode: "Filesystem",
    volumeName: `pvc-${volume.name}`,
  };
};

export const PVCS: readonly PersistentVolumeClaim[] = VOLUMES.map(claimOf);
