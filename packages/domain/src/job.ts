import { Schema } from "effect";

// A condition's status is the API's own closed set; Console branches on
// these three values rather than parsing prose.
export const JobConditionStatus = Schema.Literals(["True", "False", "Unknown"]);
export type JobConditionStatus = typeof JobConditionStatus.Type;

// The built-in conditions a batch/v1 Job can carry. Suspended records the
// spec.suspend state, FailureTarget and SuccessCriteriaMet appear while the
// controller waits for pods to exit, and SchedulingBlocked says the
// controller cannot create pods. A new type has to be added here
// deliberately rather than silently rendered as free text.
export const JobConditionType = Schema.Literals([
  "Complete",
  "Failed",
  "FailureTarget",
  "SchedulingBlocked",
  "SuccessCriteriaMet",
  "Suspended",
]);
export type JobConditionType = typeof JobConditionType.Type;

// One row of a Job's status.conditions. reason and message are the API's
// free-form explanation of a transition, so they stay strings; everything
// the UI decides on is literal.
export const JobCondition = Schema.Struct({
  lastTransitionTime: Schema.String,
  message: Schema.String,
  reason: Schema.String,
  status: JobConditionStatus,
  type: JobConditionType,
});
export type JobCondition = typeof JobCondition.Type;

// Indexed jobs give every completion a stable index; NonIndexed jobs only
// count completions. The API defaults an omitted mode to NonIndexed, so the
// reading stays optional here instead of being invented.
export const JobCompletionMode = Schema.Literals(["Indexed", "NonIndexed"]);
export type JobCompletionMode = typeof JobCompletionMode.Type;

// A Job count is a whole number that cannot be negative. A missing reading
// stays absent (the controller has not reported it yet); a negative or
// fractional one is impossible and fails to decode instead of being
// clamped.
const JobCount = Schema.Natural;

// A Job as Console lists it: the counters a run is judged on, the images
// its pods use, its owner, and the condition that explains a failure. Every
// count is optional because the controller omits it until observed, and
// absence must not become an invented zero.
export const Job = Schema.Struct({
  active: Schema.optional(JobCount),
  activeDeadlineSeconds: Schema.optional(JobCount),
  backoffLimit: Schema.optional(JobCount),
  completionMode: Schema.optional(JobCompletionMode),
  // Null until the Job finishes; the API omits both times before then.
  completionTime: Schema.NullOr(Schema.String),
  completions: Schema.optional(JobCount),
  conditions: Schema.Array(JobCondition),
  created: Schema.String,
  failed: Schema.optional(JobCount),
  images: Schema.Array(Schema.String),
  // The factory labels are how a run finds its repo and profile, so they
  // travel with the projection rather than being re-read from the raw
  // object later.
  labels: Schema.Record(Schema.String, Schema.String),
  name: Schema.String,
  namespace: Schema.String,
  // A Job owned by a CronJob names it here; an ad-hoc Job has none.
  owner: Schema.NullOr(Schema.String),
  ownerKind: Schema.optional(Schema.NullOr(Schema.String)),
  ownerUid: Schema.optional(Schema.NullOr(Schema.String)),
  parallelism: Schema.optional(JobCount),
  startTime: Schema.NullOr(Schema.String),
  succeeded: Schema.optional(JobCount),
  // An omitted suspend flag means the API's default, not suspended, so the
  // boundary can fill it without inventing a reading.
  suspend: Schema.Boolean,
  ttlSecondsAfterFinished: Schema.optional(JobCount),
  uid: Schema.optional(Schema.String),
});
export type Job = typeof Job.Type;
