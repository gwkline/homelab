import { Schema } from "effect";

import { SourceIdSchema } from "./source-provenance.ts";
import { EpochMs, NonEmpty, Probability, TaskIdSchema } from "./specs.ts";

export const TriageLabelSchema = Schema.Literals([
  "respond",
  "archive",
  "mark-read",
]);
export type TriageLabel = typeof TriageLabelSchema.Type;

export const PredictionSchema = Schema.Struct({
  artifactId: Schema.NullOr(NonEmpty),
  id: NonEmpty,
  messageId: NonEmpty,
  modelVersion: Schema.NullOr(NonEmpty),
  predicted: NonEmpty,
  predictedAt: EpochMs,
  respondScore: Schema.NullOr(Probability),
  senderDomain: Schema.NullOr(NonEmpty),
  sourceId: Schema.optionalKey(SourceIdSchema),
  taskId: TaskIdSchema,
}).check(
  Schema.makeFilter(
    ({ taskId, predicted }) =>
      taskId !== "email-classifier" ||
      Schema.is(TriageLabelSchema)(predicted) ||
      "Expected a triage label"
  )
);

export const DraftEditSchema = Schema.Struct({
  editedAt: EpochMs,
  editedDraft: Schema.String,
  id: NonEmpty,
  originalDraft: NonEmpty,
  predictionId: NonEmpty,
  prompt: NonEmpty,
});

export const OutcomeSchema = Schema.Struct({
  label: NonEmpty,
  observedAt: EpochMs,
  predictionId: NonEmpty,
});

export type Prediction = typeof PredictionSchema.Type;
export type DraftEdit = typeof DraftEditSchema.Type;
export type Outcome = typeof OutcomeSchema.Type;

export interface TimeRange {
  readonly from: number;
  readonly through: number;
}

export const inRange = (millis: number, range: TimeRange): boolean =>
  millis >= range.from && millis <= range.through;
