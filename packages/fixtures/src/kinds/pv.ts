// The PersistentVolumes backing the fixture world's claims, projected exactly
// as the console's decoder projects a live object: one local-path volume per
// catalog claim, bound to the claim's namespace at the claim's size. k3s names
// each provisioned volume after its claim, keeps Delete so the provisioner
// reclaims the directory with the claim, and mounts it as a filesystem.
import type { PersistentVolume } from "@homelab/domain/pv";

import { VOLUMES } from "../catalog.ts";
import type { FixtureVolume } from "../types.ts";

const GIB = 1_073_741_824;

// The cluster's first bind instant: a fixed world constant, never a clock
// read, so two calls serve the same objects byte for byte.
const PROVISIONED_AT = "2026-11-01T09:00:00Z";

// One catalog claim as the volume its provisioner created for it. Every claim
// in the catalog is read-write, and local-path only offers ReadWriteOnce, so
// the access mode is the one the class actually granted.
const persistentVolumeObject = (volume: FixtureVolume): PersistentVolume => ({
  accessModes: ["ReadWriteOnce"],
  capacityBytes: volume.capacityGiB * GIB,
  claim: { name: volume.name, namespace: volume.namespace },
  created: PROVISIONED_AT,
  name: `pvc-${volume.name}`,
  phase: "Bound",
  reclaimPolicy: "Delete",
  storageClass: "local-path",
  volumeMode: "Filesystem",
});

export const PERSISTENT_VOLUMES: readonly PersistentVolume[] = VOLUMES.map(
  persistentVolumeObject
);
