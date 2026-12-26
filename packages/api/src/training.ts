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
export const TrainingRun = Schema.Struct({
  dataset: Schema.String,
  gate: Schema.Literals(["passed", "failed", "pending"]),
  id: Schema.String,
  loss: Schema.Array(LossPoint),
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

export const TrainingData = Schema.Union([
  Schema.TaggedStruct("available", {
    history: Schema.Array(ReleaseEvent),
    queue: Schema.Array(LabelCandidate),
    releases: Schema.Array(ModelRelease),
    runs: Schema.Array(TrainingRun),
    samples: Schema.Array(OutputSample),
  }),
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
  "not-eligible",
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
