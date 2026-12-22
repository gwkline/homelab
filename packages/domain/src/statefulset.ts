import { Schema } from "effect";

// The StatefulSet controller rolls pods out one of two ways in this
// cluster's Kubernetes: RollingUpdate replaces them in reverse ordinal
// order, and OnDelete waits for an operator to delete each pod. Recreate is
// a feature-gated beta in newer APIs, not a strategy this cluster's API
// server accepts, so a value outside these two is a decode issue rather
// than a third branch in every page.
export const StatefulSetUpdateStrategy = Schema.Literals([
  "OnDelete",
  "RollingUpdate",
]);
export type StatefulSetUpdateStrategy = typeof StatefulSetUpdateStrategy.Type;

// OrderedReady starts and stops one ordinal at a time and waits for
// readiness; Parallel does every pod at once. The API defaults to
// OrderedReady, so a decoded StatefulSet always carries one of the two.
export const StatefulSetPodManagementPolicy = Schema.Literals([
  "OrderedReady",
  "Parallel",
]);
export type StatefulSetPodManagementPolicy =
  typeof StatefulSetPodManagementPolicy.Type;

// One container the pod template runs, init containers included in the
// order they run: init containers first, then the containers they precede.
// The image is what the detail page shows as the workload's version; the
// name keeps two containers that share an image distinguishable.
export const StatefulSetContainer = Schema.Struct({
  image: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
});
export type StatefulSetContainer = typeof StatefulSetContainer.Type;

// A StatefulSet as Console presents it: the projection of the Kubernetes
// object the list and detail pages work from. The k8s boundary decodes into
// this and defaults the status counts the API omits at zero, because those
// fields are omitted only when they are zero. Counts are Natural: the API
// reports whole pods, so a negative or fractional reading is impossible
// rather than something to clamp. Revisions stay null until the controller
// has created a revision, which is a real absence, not an invented name.
export const StatefulSet = Schema.Struct({
  availableReplicas: Schema.Natural,
  containers: Schema.NonEmptyArray(StatefulSetContainer),
  // ISO 8601, as the API returns it.
  created: Schema.String,
  currentReplicas: Schema.Natural,
  currentRevision: Schema.NullOr(Schema.NonEmptyString),
  name: Schema.NonEmptyString,
  namespace: Schema.NonEmptyString,
  podManagementPolicy: StatefulSetPodManagementPolicy,
  readyReplicas: Schema.Natural,
  replicas: Schema.Natural,
  serviceName: Schema.NonEmptyString,
  uid: Schema.optionalKey(Schema.String),
  updateRevision: Schema.NullOr(Schema.NonEmptyString),
  updateStrategy: StatefulSetUpdateStrategy,
  updatedReplicas: Schema.Natural,
});
export type StatefulSet = typeof StatefulSet.Type;
