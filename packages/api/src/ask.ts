import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { ConsoleAction } from "./console-action.ts";

export const AskTurn = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String.check(Schema.isMaxLength(4000)),
});

const AskEvidence = Schema.Struct({
  href: Schema.String,
  label: Schema.String,
  summary: Schema.String,
});

export const AskInput = Schema.Struct({
  history: Schema.Array(AskTurn).check(Schema.isMaxLength(6)),
  question: Schema.String.check(Schema.isMaxLength(500)),
});
export type AskInput = typeof AskInput.Type;

export const AskResult = Schema.Union([
  Schema.TaggedStruct("answered", {
    answer: Schema.String,
    coverage: Schema.Array(Schema.String),
    evidence: Schema.Array(AskEvidence),
    proposal: Schema.NullOr(ConsoleAction),
  }),
  Schema.TaggedStruct("unconfigured", {}),
  Schema.TaggedStruct("unavailable", {}),
]);
export type AskResult = typeof AskResult.Type;

export const AskRpcs = RpcGroup.make(
  Rpc.make("AskModelStatus", {
    success: Schema.Literals(["configured", "unconfigured"]),
  }).annotate(Rpc.TracingEnabled, "none"),
  Rpc.make("AskHomelab", {
    payload: AskInput.fields,
    success: AskResult,
  }).annotate(Rpc.TracingEnabled, "none")
);
