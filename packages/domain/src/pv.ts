import { Schema } from "effect";

// How a volume may be mounted: the API's closed set, so the UI can call out
// a single-writer volume instead of parsing free-form text. ReadWriteOncePod
// is a real mode, not a spelling of ReadWriteOnce: it confines the volume to
// one pod, so folding it into the other would misreport who may mount it.
export const PersistentVolumeAccessMode = Schema.Literals([
  "ReadWriteOnce",
  "ReadOnlyMany",
  "ReadWriteMany",
  "ReadWriteOncePod",
]);
export type PersistentVolumeAccessMode = typeof PersistentVolumeAccessMode.Type;

// What happens to the backing data when no claim holds the volume. Retain
// keeps it for a human, Delete lets the provisioner reclaim it, and Recycle
// is the API's legacy scrub-and-reuse policy. All three are still legal
// values, so a volume carrying one must not fail the decode.
export const PersistentVolumeReclaimPolicy = Schema.Literals([
  "Retain",
  "Delete",
  "Recycle",
]);
export type PersistentVolumeReclaimPolicy =
  typeof PersistentVolumeReclaimPolicy.Type;

// The volume's lifecycle as the API reports it. Available means unbound,
// Released means the claim is gone but the policy kept the data, and Failed
// needs an operator. There is no sixth state to fall back to.
export const PersistentVolumePhase = Schema.Literals([
  "Pending",
  "Available",
  "Bound",
  "Released",
  "Failed",
]);
export type PersistentVolumePhase = typeof PersistentVolumePhase.Type;

// Filesystem volumes mount as directories; Block volumes are raw devices a
// workload formats itself. The API defaults an omitted mode to Filesystem.
export const PersistentVolumeMode = Schema.Literals(["Filesystem", "Block"]);
export type PersistentVolumeMode = typeof PersistentVolumeMode.Type;

// When the provisioner creates the backing volume: immediately, or only once
// a pod is scheduled so the volume lands on that pod's node.
export const StorageClassVolumeBindingMode = Schema.Literals([
  "Immediate",
  "WaitForFirstConsumer",
]);
export type StorageClassVolumeBindingMode =
  typeof StorageClassVolumeBindingMode.Type;

// The claim a volume is bound to. Namespace and name are enough to name its
// owner in the UI; the rest of the API's claimRef is identity the panel
// never shows.
export const PersistentVolumeClaimReference = Schema.Struct({
  name: Schema.String,
  namespace: Schema.String,
});
export type PersistentVolumeClaimReference =
  typeof PersistentVolumeClaimReference.Type;

// A persistent volume as the storage pages present it: the projection of the
// cluster object the UI works from. The k8s boundary decodes into this and
// parses spec.capacity.storage into bytes. Capacity is required and a byte
// count is a whole non-negative number, so an impossible reading is an issue
// rather than something to clamp. A volume with no class of its own carries
// null, which is a fact, not a missing field.
export const PersistentVolume = Schema.Struct({
  accessModes: Schema.Array(PersistentVolumeAccessMode),
  // Bytes, parsed from the API's storage quantity by the boundary.
  capacityBytes: Schema.Natural,
  claim: Schema.NullOr(PersistentVolumeClaimReference),
  // ISO 8601, as the API returns it.
  created: Schema.String,
  name: Schema.String,
  phase: PersistentVolumePhase,
  // The API defaults an omitted policy to Retain for a statically created
  // volume, so the boundary writes one of the three values, never null.
  reclaimPolicy: PersistentVolumeReclaimPolicy,
  // Null when the volume has no class of its own, as the SSD volumes do.
  storageClass: Schema.NullOr(Schema.String),
  volumeMode: PersistentVolumeMode,
});
export type PersistentVolume = typeof PersistentVolume.Type;

// A storage class as the storage pages present it: the provisioner's policy,
// which decides what new claims do when they name no class and how their
// volumes are created. allowVolumeExpansion and the default marker are
// optional in the API; the boundary resolves them to the meaning the page
// needs (absent expansion is false, absent annotation is not the default)
// rather than leaving the UI to guess.
export const StorageClass = Schema.Struct({
  allowVolumeExpansion: Schema.Boolean,
  // True when the class carries the is-default-class annotation: the class
  // new claims pick when they name none.
  isDefault: Schema.Boolean,
  name: Schema.String,
  provisioner: Schema.String,
  reclaimPolicy: PersistentVolumeReclaimPolicy,
  volumeBindingMode: StorageClassVolumeBindingMode,
});
export type StorageClass = typeof StorageClass.Type;
