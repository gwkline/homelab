import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { ConsoleAction } from "./console-action.ts";

export const maxAskText = 4000;

export const AskTurn = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String.check(Schema.isMaxLength(maxAskText)),
});

const AskEvidence = Schema.Struct({
  href: Schema.String,
  kind: Schema.optional(Schema.Literal("knowledge")),
  label: Schema.String,
  summary: Schema.String,
});

export const AskModelSource = Schema.Literals(["homelab", "mac", "voice"]);
export type AskModelSource = typeof AskModelSource.Type;

export const AskModelOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  source: AskModelSource,
});
export type AskModelOption = typeof AskModelOption.Type;

// A failed model-list probe is not necessarily an inference outage; some
// OpenAI-compatible servers do not implement model discovery.
export const AskBackendStatus = Schema.Literals([
  "listed",
  "unreachable",
  "rejected",
  "unsupported",
  "invalid",
  "error",
  "unconfigured",
]);
export type AskBackendStatus = typeof AskBackendStatus.Type;

export const AskModelsResult = Schema.Struct({
  // Optional during rolling upgrades: an older replica does not report this.
  homelabStatus: Schema.optional(AskBackendStatus),
  macConfigured: Schema.Boolean,
  macOnline: Schema.Boolean,
  macStatus: Schema.optional(AskBackendStatus),
  models: Schema.Array(AskModelOption),
});
export type AskModelsResult = typeof AskModelsResult.Type;

export const AskInput = Schema.Struct({
  history: Schema.Array(AskTurn).check(Schema.isMaxLength(6)),
  model: Schema.optional(Schema.String),
  question: Schema.String.check(Schema.isMaxLength(maxAskText)),
  source: Schema.optional(AskModelSource),
});
export type AskInput = typeof AskInput.Type;

export const AskResult = Schema.Union([
  Schema.TaggedStruct("answered", {
    answer: Schema.String,
    coverage: Schema.Array(Schema.String),
    evidence: Schema.Array(AskEvidence),
    model: Schema.optional(Schema.String),
    proposal: Schema.NullOr(ConsoleAction),
    source: Schema.optional(AskModelSource),
  }),
  Schema.TaggedStruct("unconfigured", {}),
  Schema.TaggedStruct("unavailable", {}),
]);
export type AskResult = typeof AskResult.Type;

export const AskRpcs = RpcGroup.make(
  Rpc.make("AskModels", {
    success: AskModelsResult,
  }).annotate(Rpc.TracingEnabled, "none"),
  Rpc.make("AskModelStatus", {
    success: Schema.Literals(["configured", "unconfigured"]),
  }).annotate(Rpc.TracingEnabled, "none"),
  Rpc.make("AskHomelab", {
    payload: AskInput.fields,
    success: AskResult,
  }).annotate(Rpc.TracingEnabled, "none")
);
