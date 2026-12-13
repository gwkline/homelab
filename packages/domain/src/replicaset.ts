import { Schema } from "effect";

// A ReplicaSet's only condition type reports that it could not create its
// pods. Keeping it a closed union means a new API type reaches Console as
// a decode issue rather than as a string the UI would silently mislabel.
export const ReplicaSetConditionType = Schema.Literals(["ReplicaFailure"]);
export type ReplicaSetConditionType = typeof ReplicaSetConditionType.Type;

// Kubernetes condition status has exactly these three values; anything else
// means the object is not one Console knows how to read.
export const ReplicaSetConditionStatus = Schema.Literals([
  "True",
  "False",
  "Unknown",
]);
export type ReplicaSetConditionStatus = typeof ReplicaSetConditionStatus.Type;

export const ReplicaSetCondition = Schema.Struct({
  status: ReplicaSetConditionStatus,
  type: ReplicaSetConditionType,
});
export type ReplicaSetCondition = typeof ReplicaSetCondition.Type;

// A selector requirement's operator is a closed set; Console branches on
// it to decide whether the values list is meaningful.
export const LabelSelectorOperator = Schema.Literals([
  "In",
  "NotIn",
  "Exists",
  "DoesNotExist",
]);
export type LabelSelectorOperator = typeof LabelSelectorOperator.Type;

export const LabelSelectorRequirement = Schema.Struct({
  key: Schema.String,
  operator: LabelSelectorOperator,
  // Exists and DoesNotExist carry no values; the boundary normalizes the
  // API's omitted list to empty so every requirement has one shape.
  values: Schema.Array(Schema.String),
});
export type LabelSelectorRequirement = typeof LabelSelectorRequirement.Type;

export const LabelSelector = Schema.Struct({
  matchExpressions: Schema.Array(LabelSelectorRequirement),
  // The API omits an empty map; the boundary normalizes it to {}.
  matchLabels: Schema.Record(Schema.String, Schema.String),
});
export type LabelSelector = typeof LabelSelector.Type;

// A ReplicaSet as Console presents it: the projection of a Kubernetes
// ReplicaSet the workload pages work from. The k8s boundary decodes into
// this, lifts the owning Deployment out of metadata, and normalizes the
// fields the API omits.
export const ReplicaSet = Schema.Struct({
  // The status counters are omitempty in the API: when a count is absent
  // the reading is absent, never a zero Console would invent.
  availableReplicas: Schema.optionalKey(Schema.Finite),
  // An empty list is the healthy case; a ReplicaFailure is why it cannot
  // create pods.
  conditions: Schema.Array(ReplicaSetCondition),
  // ISO 8601, as the API returns it.
  created: Schema.String,
  // spec.replicas is defaulted by the API, so a stored ReplicaSet always
  // carries the desired count.
  desiredReplicas: Schema.Finite,
  fullyLabeledReplicas: Schema.optionalKey(Schema.Finite),
  // Every container image in the pod template, in template order.
  images: Schema.Array(Schema.String),
  name: Schema.String,
  namespace: Schema.String,
  // The Deployment that owns this revision, or null for a ReplicaSet
  // created by hand with no controller.
  owner: Schema.NullOr(Schema.String),
  ownerKind: Schema.optionalKey(Schema.NullOr(Schema.String)),
  ownerUid: Schema.optionalKey(Schema.NullOr(Schema.String)),
  readyReplicas: Schema.optionalKey(Schema.Finite),
  selector: LabelSelector,
  uid: Schema.optionalKey(Schema.String),
});
export type ReplicaSet = typeof ReplicaSet.Type;
