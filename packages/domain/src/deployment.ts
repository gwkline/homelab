import { Schema } from "effect";

import { LabelSelector } from "./replicaset.ts";

// A Deployment condition is always one of three kinds: capacity is
// available, a rollout is still progressing, or the controller could not
// create a ReplicaSet. The UI branches on this type instead of the
// free-form Reason string.
export const DeploymentConditionType = Schema.Literals([
  "Available",
  "Progressing",
  "ReplicaFailure",
]);
export type DeploymentConditionType = typeof DeploymentConditionType.Type;

// The API's tri-state condition status, the same set Node and Pod
// conditions use.
export const DeploymentConditionStatus = Schema.Literals([
  "True",
  "False",
  "Unknown",
]);
export type DeploymentConditionStatus = typeof DeploymentConditionStatus.Type;

// One status.conditions row. Reason and message are omitted when the
// controller has nothing to report, so they stay absent rather than
// becoming empty strings the UI would have to special-case.
export const DeploymentCondition = Schema.Struct({
  message: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  status: DeploymentConditionStatus,
  type: DeploymentConditionType,
});
export type DeploymentCondition = typeof DeploymentCondition.Type;

// The controller replaces pods in one of two ways. Both are valid API
// values even though this cluster currently runs every Deployment as
// RollingUpdate, so the closed set keeps both.
export const DeploymentStrategyType = Schema.Literals([
  "Recreate",
  "RollingUpdate",
]);
export type DeploymentStrategyType = typeof DeploymentStrategyType.Type;

// A Deployment as Console presents it: the projection of a Kubernetes
// Deployment the list, detail and workload pages work from. The k8s
// boundary decodes into this and flattens the pod template's images.
export const Deployment = Schema.Struct({
  // Status counts are omitempty: a fresh rollout has no readyReplicas key
  // at all, and a count of zero is absent rather than an invented 0.
  // Natural rejects a negative or fractional reading as an issue instead
  // of clamping it into plausibility.
  availableReplicas: Schema.optionalKey(Schema.Natural),
  conditions: Schema.Array(DeploymentCondition),
  // ISO 8601, as the API returns it.
  created: Schema.String,
  // spec.replicas, which the API defaults to 1; it is the desired count
  // every other replica field is judged against.
  desiredReplicas: Schema.Natural,
  // metadata.generation against status.observedGeneration: a mismatch
  // means the controller has not seen the latest spec and the status
  // counts are stale.
  generation: Schema.Natural,
  // Every container image in the pod template, in template order.
  images: Schema.Array(Schema.String),
  name: Schema.String,
  namespace: Schema.String,
  observedGeneration: Schema.optionalKey(Schema.Natural),
  paused: Schema.optionalKey(Schema.Boolean),
  readyReplicas: Schema.optionalKey(Schema.Natural),
  selector: Schema.optionalKey(LabelSelector),
  // spec.strategy.type; the API defaults it to RollingUpdate.
  strategy: DeploymentStrategyType,
  uid: Schema.optionalKey(Schema.String),
  unavailableReplicas: Schema.optionalKey(Schema.Natural),
  updatedReplicas: Schema.optionalKey(Schema.Natural),
});
export type Deployment = typeof Deployment.Type;
