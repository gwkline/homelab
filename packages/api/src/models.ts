import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { EmailLabel } from "./email-label.ts";
import { ChangeModelRelease, GetTraining } from "./training.ts";

export { EmailLabel } from "./email-label.ts";

export const ModelId = Schema.Literals(["email-classifier", "gavin-voice"]);
export const ModelHealth = Schema.Literals([
  "ready",
  "degraded",
  "unconfigured",
  "unreachable",
]);
export const ModelCard = Schema.Struct({
  device: Schema.NullOr(Schema.String),
  health: ModelHealth,
  id: ModelId,
  version: Schema.NullOr(Schema.String),
});

export const VoiceMode = Schema.Literals(["current", "classic", "compare"]);
export const VoiceYear = Schema.Int.check(
  Schema.isBetween({ maximum: 2022, minimum: 2000 })
);
export const VoiceInput = Schema.Struct({
  mode: VoiceMode,
  prompt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  year: VoiceYear,
});
export type VoiceInput = typeof VoiceInput.Type;

export const EmailInput = Schema.Struct({
  from: Schema.String.check(Schema.isMaxLength(320)),
  snippet: Schema.String.check(Schema.isMaxLength(4000)),
  subject: Schema.String.check(Schema.isMaxLength(500)),
});
export type EmailInput = typeof EmailInput.Type;

const Probability = Schema.Finite.check(
  Schema.isBetween({ maximum: 1, minimum: 0 })
);
export const EmailPrediction = Schema.Struct({
  inference_device: Schema.optional(Schema.String),
  label: EmailLabel,
  latency_ms: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  model_version: Schema.String,
  probabilities: Schema.Struct({
    archive: Probability,
    "mark-read": Probability,
    respond: Probability,
  }),
});

export const EmailFeedback = Schema.Struct({
  correctLabel: EmailLabel,
  email: EmailInput,
  predictedLabel: EmailLabel,
});
export type EmailFeedback = typeof EmailFeedback.Type;

const Unconfigured = Schema.TaggedStruct("unconfigured", {});
const Unreachable = Schema.TaggedStruct("unreachable", {});
export const EmailResult = Schema.Union([
  Schema.TaggedStruct("available", { prediction: EmailPrediction }),
  Unconfigured,
  Unreachable,
]);

export const VoiceResult = Schema.Array(
  Schema.Struct({
    register: Schema.Literals(["current", "classic"]),
    result: Schema.Union([
      Schema.TaggedStruct("available", { text: Schema.String }),
      Unconfigured,
      Unreachable,
    ]),
  })
);

export const FeedbackResult = Schema.Literals([
  "audit-unavailable",
  "saved",
  "saved-unaudited",
  "unconfigured",
  "unreachable",
  "invalid",
  "forbidden",
]);

export const ModelsRpcs = RpcGroup.make(
  GetTraining,
  ChangeModelRelease,
  Rpc.make("ListModels", {
    success: Schema.Struct({
      cards: Schema.Array(ModelCard),
      feedbackAllowed: Schema.Boolean,
      feedbackEnabled: Schema.Boolean,
    }),
  }),
  Rpc.make("ClassifyEmail", {
    payload: EmailInput.fields,
    success: EmailResult,
  }).annotate(Rpc.TracingEnabled, "none"),
  Rpc.make("GenerateVoice", {
    payload: VoiceInput.fields,
    success: VoiceResult,
  }).annotate(Rpc.TracingEnabled, "none"),
  Rpc.make("SaveEmailFeedback", {
    payload: EmailFeedback.fields,
    success: FeedbackResult,
  }).annotate(Rpc.TracingEnabled, "none")
);
