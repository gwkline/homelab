import { Schema } from "effect";
import { Rpc } from "effect/rpc";

import { EmailLabel } from "./email-label.ts";

export const TrainedModel = Schema.Literals([
  "email-classifier",
  "gavin-voice",
]);
export type TrainedModel = typeof TrainedModel.Type;

const Metric = Schema.Struct({
  better: Schema.Literals(["higher", "lower"]),
  name: Schema.String,
  value: Schema.Finite,
});
const LossPoint = Schema.Struct({
  step: Schema.Natural,
  train: Schema.Finite,
  validation: Schema.Finite,
});
const Count = Schema.Natural;
const Rate = Schema.NullOr(
  Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 }))
);
export const TrainingFreshness = Schema.Struct({
  horizonDays: Count,
  lastCompletedRunAt: Schema.NullOr(Count),
  staleAfterMs: Count,
  status: Schema.Literals(["fresh", "stale", "empty"]),
});
export const TrainingLineage = Schema.Struct({
  artifactId: Schema.String,
  createdAt: Count,
  datasetDigest: Schema.String,
  gitSha: Schema.String,
  modelVersion: Schema.String,
  parentArtifactId: Schema.NullOr(Schema.String),
  specDigest: Schema.String,
  stage: Schema.Literals(["shadow", "canary", "promote", "rollback"]),
  stageStartedAt: Count,
});
export const TrainingCoverage = Schema.Struct({
  confirmedCount: Count,
  coverageRate: Rate,
  eligiblePredictions: Count,
  pendingCount: Count,
  proxyCount: Count,
});
const Outcomes = {
  falseArchives: Count,
  inboxReductionCount: Count,
  inboxReductionDenominator: Count,
  inboxReductionRate: Rate,
  inboxRestorations: Count,
  missedReplies: Count,
};
export const TrainingOutcomes = Schema.Struct({
  ...Outcomes,
  denominators: Schema.Struct({
    actualResponds: Count,
    autoArchivedProxies: Count,
    confirmedOutcomes: Count,
    eligiblePredictions: Count,
    scoredRespondPredictions: Count,
  }),
});
export const TrainingGate = Schema.Struct({
  count: Count,
  interval: Schema.NullOr(
    Schema.Struct({
      count: Count,
      estimate: Schema.Finite,
      lower: Schema.Finite,
      upper: Schema.Finite,
    })
  ),
  kind: Schema.Literals(["frozen", "rolling"]),
  metric: Schema.String,
  minLowerBound: Schema.Finite,
  minSamples: Count,
  status: Schema.Literals([
    "passed",
    "below-threshold",
    "insufficient",
    "invalid",
  ]),
});
const ShadowSide = Schema.Struct({
  ...Outcomes,
  artifactId: Schema.String,
  lineage: TrainingLineage,
  matchedEligibleCount: Count,
  missingScores: Count,
  modelVersion: Schema.String,
});
export const TrainingShadowComparison = Schema.Struct({
  blockReasons: Schema.Array(Schema.String),
  candidate: ShadowSide,
  current: ShadowSide,
  leakageChecked: Schema.Boolean,
  leakageDetected: Schema.Boolean,
  matchedEligibleCount: Count,
  pairedBaseline: Schema.Struct({
    count: Count,
    lowerDelta: Schema.NullOr(Schema.Finite),
    metric: Schema.String,
    minDelta: Schema.Finite,
    passed: Schema.Boolean,
  }),
  promotionEligible: Schema.Boolean,
  window: Schema.Struct({ from: Count, horizonDays: Count, through: Count }),
});
export const TrainingRun = Schema.Struct({
  dataset: Schema.String,
  gate: Schema.Literals(["passed", "failed", "pending"]),
  id: Schema.String,
  loss: Schema.Array(LossPoint),
  lossAvailable: Schema.optionalKey(Schema.Boolean),
  metrics: Schema.Array(Metric),
  model: TrainedModel,
  startedAt: Schema.String,
  state: Schema.Literals(["running", "completed", "failed"]),
  version: Schema.String,
});
export type TrainingRun = typeof TrainingRun.Type;

export const ModelRelease = Schema.Struct({
  model: TrainedModel,
  previousRunId: Schema.NullOr(Schema.String),
  servingRunId: Schema.String,
});
export type ModelRelease = typeof ModelRelease.Type;

export const ReleaseAction = Schema.Literals(["promote", "rollback"]);
const ReleaseEvent = Schema.Struct({
  action: ReleaseAction,
  actor: Schema.String,
  at: Schema.String,
  model: TrainedModel,
  version: Schema.String,
});

export const OutputSample = Schema.Struct({
  id: Schema.String,
  input: Schema.String,
  output: Schema.String,
  runId: Schema.String,
});
export type OutputSample = typeof OutputSample.Type;

export const LabelCandidate = Schema.Struct({
  confidence: Schema.Finite,
  from: Schema.String,
  id: Schema.String,
  predictedLabel: EmailLabel,
  snippet: Schema.String,
  subject: Schema.String,
});
export type LabelCandidate = typeof LabelCandidate.Type;

const trainingSnapshot = {
  coverage: TrainingCoverage,
  freshness: TrainingFreshness,
  gateEvidence: Schema.Struct({
    frozen: Schema.Array(TrainingGate),
    rolling: Schema.Array(TrainingGate),
  }),
  lineage: Schema.Struct({
    candidate: Schema.NullOr(TrainingLineage),
    current: Schema.NullOr(TrainingLineage),
  }),
  manualCorrectionsConsumed: Count,
  outcomes: TrainingOutcomes,
  sampleCount: Count,
  shadowComparison: Schema.NullOr(TrainingShadowComparison),
};
const trainingAvailability = {
  freshness: Schema.optionalKey(TrainingFreshness),
};
export const TrainingData = Schema.Union([
  Schema.TaggedStruct("available", {
    history: Schema.Array(ReleaseEvent),
    promotionBlockedReason: Schema.optionalKey(Schema.String),
    queue: Schema.Array(LabelCandidate),
    releaseBlockedReason: Schema.optionalKey(Schema.String),
    releases: Schema.Array(ModelRelease),
    runs: Schema.Array(TrainingRun),
    samples: Schema.Array(OutputSample),
    snapshot: Schema.optionalKey(Schema.Struct(trainingSnapshot)),
  }),
  Schema.TaggedStruct("empty", trainingAvailability),
  Schema.TaggedStruct("failed", trainingAvailability),
  Schema.TaggedStruct("pending", trainingAvailability),
  Schema.TaggedStruct("skipped", trainingAvailability),
  Schema.TaggedStruct("permission-denied", {}),
  Schema.TaggedStruct("unreachable", {}),
  Schema.TaggedStruct("unconfigured", {}),
]);
export type TrainingData = typeof TrainingData.Type;

export const ReleaseChange = Schema.Struct({
  action: ReleaseAction,
  confirmation: Schema.Boolean,
  // What the operator saw serving; a change against stale state is refused.
  expectedServingRunId: Schema.String,
  model: TrainedModel,
  runId: Schema.String,
});
export type ReleaseChange = typeof ReleaseChange.Type;

export const ReleaseResult = Schema.Literals([
  "applied",
  "confirmation-required",
  "conflict",
  "forbidden",
  "health-failed",
  "not-eligible",
  "rolled-back",
  "serving-unavailable",
  "stale-evidence",
  "unconfigured",
]);
export type ReleaseResult = typeof ReleaseResult.Type;

export const GetTraining = Rpc.make("GetTraining", {
  success: Schema.Struct({
    data: TrainingData,
    releaseAllowed: Schema.Boolean,
  }),
});
export const ChangeModelRelease = Rpc.make("ChangeModelRelease", {
  payload: ReleaseChange.fields,
  success: ReleaseResult,
});
