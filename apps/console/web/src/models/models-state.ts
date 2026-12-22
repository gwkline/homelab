import {
  EmailInput,
  EmailLabel,
  EmailResult,
  FeedbackResult,
  VoiceMode,
  VoiceResult,
  VoiceYear,
} from "@homelab/api/models";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { ListModels } from "./list-models.ts";

export const Messages = UiSchema.TaggedEnum({
  Classified: { result: EmailResult },
  Classify: {},
  Corrected: { label: Schema.NullOr(EmailLabel) },
  EmailEdited: {
    field: Schema.Literals(["from", "subject", "snippet"]),
    value: Schema.String,
  },
  FeedbackSaved: { status: FeedbackResult },
  Flag: {},
  Generate: {},
  Generated: { result: VoiceResult },
  ModePicked: { mode: VoiceMode },
  PromptEdited: { value: Schema.String },
  YearPicked: { year: VoiceYear },
});

export const ModelState = Schema.Struct({
  correctLabel: Schema.NullOr(EmailLabel),
  email: EmailInput,
  emailBusy: Schema.Boolean,
  emailResult: Schema.NullOr(EmailResult),
  feedbackBusy: Schema.Boolean,
  feedbackStatus: Schema.NullOr(FeedbackResult),
  mode: VoiceMode,
  prompt: Schema.String,
  voiceBusy: Schema.Boolean,
  voiceResult: VoiceResult,
  year: VoiceYear,
});

export const ModelsPageDef = Html.component({
  message: Messages,
  model: ModelState,
  name: "ModelsPage",
  queries: { registry: { args: () => ({}), query: ListModels } },
});
