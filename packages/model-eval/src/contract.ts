import { Context, Schema } from "effect";
import type { Effect } from "effect";

import type { ModelAdapterError } from "./errors.ts";

export const ModelIdentity = Schema.Struct({
  adapterId: Schema.NonEmptyString,
  adapterVersion: Schema.NonEmptyString,
  modelId: Schema.NonEmptyString,
  modelVersion: Schema.NonEmptyString,
  provider: Schema.NonEmptyString,
});
export type ModelIdentity = typeof ModelIdentity.Type;

export const ByteLimit = Schema.Int.check(Schema.isGreaterThan(0));
export const TokenCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const ModelCapabilities = Schema.Struct({
  chat: Schema.Boolean,
  jsonMode: Schema.Boolean,
  maxInputBytes: ByteLimit,
  maxOutputBytes: ByteLimit,
  streaming: Schema.Boolean,
  toolCalls: Schema.Boolean,
});
export type ModelCapabilities = typeof ModelCapabilities.Type;

export const ModelRequest = Schema.Struct({
  maxTokens: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  messages: Schema.Array(
    Schema.Struct({
      content: Schema.String,
      role: Schema.Literals(["system", "user", "assistant"]),
    })
  ).check(Schema.isMinLength(1)),
  responseFormat: Schema.optionalKey(Schema.Literals(["text", "json"])),
  stream: Schema.optionalKey(Schema.Boolean),
  timeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  tools: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        description: Schema.optionalKey(Schema.String),
        name: Schema.NonEmptyString,
        parameters: Schema.Json,
      })
    )
  ),
});
export type ModelRequest = typeof ModelRequest.Type;

export const modelResultFields = {
  finishReason: Schema.Literals(["stop", "length", "other"]),
  text: Schema.String,
  usage: Schema.optionalKey(
    Schema.Struct({
      inputTokens: Schema.optionalKey(TokenCount),
      outputTokens: Schema.optionalKey(TokenCount),
    })
  ),
};
export const ModelResult = Schema.Struct({
  ...modelResultFields,
  identity: ModelIdentity,
});
export type ModelResult = typeof ModelResult.Type;

export interface ModelAdapterService {
  readonly identity: ModelIdentity;
  readonly capabilities: ModelCapabilities;
  readonly generate: (
    request: ModelRequest
  ) => Effect.Effect<ModelResult, ModelAdapterError>;
}

export class ModelAdapter extends Context.Service<
  ModelAdapter,
  ModelAdapterService
>()("@homelab/model-eval/ModelAdapter") {}
