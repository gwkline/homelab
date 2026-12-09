import { Schema } from "effect";

// A claim's lifecycle is one of these three phases. Lost is a real end
// state: the bound volume disappeared, so a claim that was Bound must not
// be folded back into Pending.
export const PvcPhase = Schema.Literals(["Pending", "Bound", "Lost"]);
export type PvcPhase = typeof PvcPhase.Type;

// How many nodes and pods may mount the volume. ReadWriteOncePod confines a
// volume to a single pod, which is a stronger guarantee than ReadWriteOnce,
// so the two stay distinct rather than spelling one another.
export const PvcAccessMode = Schema.Literals([
  "ReadWriteOnce",
  "ReadOnlyMany",
  "ReadWriteMany",
  "ReadWriteOncePod",
]);
export type PvcAccessMode = typeof PvcAccessMode.Type;

// The form the volume takes inside a pod. The API defaults an omitted
// volumeMode to Filesystem; the projection keeps that default out of the
// schema so a claim that never stated one stays visibly unset.
export const PvcVolumeMode = Schema.Literals(["Filesystem", "Block"]);
export type PvcVolumeMode = typeof PvcVolumeMode.Type;

// Storage sizes reach the panel as byte counts. A negative or non-finite
// count is impossible, so it is a decode issue rather than a number the UI
// would render.
const ByteCount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

// A claim as the storage pages present it: the projection of a Kubernetes
// PersistentVolumeClaim. capacityBytes appears only once the claim binds,
// and an expansion can push it past requestedBytes, so the two are kept
// apart. The API omits every optional field when it is unset, so an absent
// value stays absent here rather than becoming zero or an empty string.
export const PersistentVolumeClaim = Schema.Struct({
  // spec.accessModes; a claim with none can never bind.
  accessModes: Schema.NonEmptyArray(PvcAccessMode),
  // status.capacity.storage; a Pending claim has no capacity reading.
  capacityBytes: Schema.optionalKey(ByteCount),
  // ISO 8601, as the API returns it.
  created: Schema.String,
  name: Schema.NonEmptyString,
  namespace: Schema.NonEmptyString,
  // status.phase; the controller sets it, so a claim observed before the
  // controller has seen it carries no phase rather than an invented one.
  phase: Schema.optionalKey(PvcPhase),
  // spec.resources.requests.storage, the budget the claim was created with.
  requestedBytes: ByteCount,
  // spec.storageClassName: an absent value lets the cluster's default class
  // apply, while an explicit "" binds without a class. Both are real states.
  storageClass: Schema.optionalKey(Schema.String),
  // spec.volumeMode; absent means the API's Filesystem default.
  volumeMode: Schema.optionalKey(PvcVolumeMode),
  // spec.volumeName; absent until the claim binds to a volume.
  volumeName: Schema.optionalKey(Schema.NonEmptyString),
});
export type PersistentVolumeClaim = typeof PersistentVolumeClaim.Type;
