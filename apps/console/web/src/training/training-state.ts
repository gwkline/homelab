import {
  EmailInput,
  EmailLabel,
  EmailResult,
  FeedbackResult,
  VoiceMode,
  VoiceResult,
  VoiceYear,
} from "@homelab/api/models";
import {
  ReleaseChange,
  ReleaseResult,
  TrainedModel,
} from "@homelab/api/training";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { GetTraining } from "./get-training.ts";
import { ListModels } from "./list-models.ts";

export const Messages = UiSchema.TaggedEnum({
  Cancel: {},
  Classified: { result: EmailResult },
  Classify: {},
  Confirm: {},
  Corrected: { label: Schema.NullOr(EmailLabel) },
  EmailEdited: {
    field: Schema.Literals(["from", "subject", "snippet"]),
    value: Schema.String,
  },
  FeedbackSaved: { status: FeedbackResult },
  Flag: {},
  Generate: {},
  Generated: { result: VoiceResult },
  Label: { email: EmailInput, id: Schema.String },
  ModePicked: { mode: VoiceMode },
  ModelPicked: { model: TrainedModel },
  PromptEdited: { value: Schema.String },
  Released: { result: Schema.NullOr(ReleaseResult) },
  Review: { change: ReleaseChange },
  RunPicked: { id: Schema.String },
  YearPicked: { year: VoiceYear },
});

const TrainingState = Schema.Struct({
  correctLabel: Schema.NullOr(EmailLabel),
  email: EmailInput,
  emailBusy: Schema.Boolean,
  emailResult: Schema.NullOr(EmailResult),
  feedbackBusy: Schema.Boolean,
  feedbackStatus: Schema.NullOr(FeedbackResult),
  labeled: Schema.Array(Schema.String),
  mode: VoiceMode,
  model: TrainedModel,
  pending: Schema.NullOr(ReleaseChange),
  prompt: Schema.String,
  queueId: Schema.NullOr(Schema.String),
  releaseBusy: Schema.Boolean,
  releaseNotice: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  voiceBusy: Schema.Boolean,
  voiceResult: VoiceResult,
  year: VoiceYear,
});

export const TrainingPageDef = Html.component({
  message: Messages,
  model: TrainingState,
  name: "TrainingPage",
  queries: {
    registry: { args: () => ({}), query: ListModels },
    training: { args: () => ({}), query: GetTraining },
  },
});

export type H = Html.H<typeof Messages.Type>;
export type State = typeof TrainingState.Type;
