import { Schema } from "effect";

// The controllers that publish a long-running app with replicas. A Job or
// CronJob is a run, not an app, and a ReplicaSet is an implementation step
// of its Deployment, so neither becomes a workload row.
export const WorkloadKind = Schema.Literals([
  "Deployment",
  "StatefulSet",
  "DaemonSet",
]);
export type WorkloadKind = typeof WorkloadKind.Type;

// The single health an app row shows, computed once from its controller
// instead of making every page re-derive it from the different conditions
// and counters each kind reports. Progressing is a rollout that is behind
// but not failing; degraded means the controller reports an unavailable or
// failed state; unknown means it has no status to judge yet.
export const WorkloadHealth = Schema.Literals([
  "healthy",
  "progressing",
  "degraded",
  "unknown",
]);
export type WorkloadHealth = typeof WorkloadHealth.Type;

// A pod template always declares at least one container, so an empty list
// is a malformed workload rather than an app with no version to show.
export const WorkloadContainer = Schema.Struct({
  image: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
});
export type WorkloadContainer = typeof WorkloadContainer.Type;

// The replica readings the three controllers share, named for what they
// mean rather than for each API's field. Each is optional because a
// controller omits a counter until it has observed it, and a DaemonSet has
// no desired count before its status exists; an absent count stays absent
// instead of becoming an invented zero.
export const WorkloadReplicas = Schema.Struct({
  available: Schema.optionalKey(Schema.Natural),
  desired: Schema.optionalKey(Schema.Natural),
  ready: Schema.optionalKey(Schema.Natural),
  unavailable: Schema.optionalKey(Schema.Natural),
  updated: Schema.optionalKey(Schema.Natural),
});
export type WorkloadReplicas = typeof WorkloadReplicas.Type;

// The tag an image reference names, or null when it names none. A tag is
// the version the cluster runs; a digest-only reference has no version the
// API can state, and the implicit "latest" is not a value the manifest
// wrote, so neither is invented here. A registry port stays out because
// the tag separator is the last colon after the last slash.
export const versionFromImage = (image: string): string | null => {
  const digest = image.indexOf("@");
  const reference = digest === -1 ? image : image.slice(0, digest);
  const colon = reference.lastIndexOf(":");
  if (colon <= reference.lastIndexOf("/")) {
    return null;
  }
  const tag = reference.slice(colon + 1);
  return tag.length === 0 ? null : tag;
};

// A workload as the console presents it: one app-level row over one
// controller and the pods it owns. The k8s boundary projects each
// controller kind into this shape so the list and detail pages branch on
// health and kind rather than on three different object schemas.
export const Workload = Schema.Struct({
  containers: Schema.NonEmptyArray(WorkloadContainer),
  // ISO 8601, as the API returns it.
  created: Schema.String,
  health: WorkloadHealth,
  kind: WorkloadKind,
  name: Schema.NonEmptyString,
  namespace: Schema.NonEmptyString,
  replicas: WorkloadReplicas,
  // The tag the primary container runs, or null when its image carries
  // none; see versionFromImage.
  version: Schema.NullOr(Schema.NonEmptyString),
});
export type Workload = typeof Workload.Type;
