import { Buffer } from "node:buffer";

import { Effect, Schema } from "effect";

import { ModelCapabilities, ModelRequest } from "./contract.ts";
import type { ModelAdapterService } from "./contract.ts";
import { modelAdapterError } from "./errors.ts";

export const defaultCapabilities = {
  chat: true,
  jsonMode: false,
  maxInputBytes: 16_384,
  maxOutputBytes: 16_384,
  streaming: false,
  toolCalls: false,
} satisfies ModelCapabilities;

const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(ModelRequest));
const validateCapabilities = Schema.decodeEffect(ModelCapabilities);

export const checkedGenerate =
  (
    capabilities: ModelCapabilities,
    generate: ModelAdapterService["generate"]
  ): ModelAdapterService["generate"] =>
  (request) =>
    Effect.gen(function* () {
      yield* validateCapabilities(capabilities).pipe(
        Effect.mapError(() => modelAdapterError("invalid-request"))
      );
      const encoded = yield* encodeRequest(request).pipe(
        Effect.mapError(() => modelAdapterError("invalid-request"))
      );
      if (
        !capabilities.chat ||
        (request.responseFormat === "json" && !capabilities.jsonMode) ||
        (request.tools !== undefined &&
          request.tools.length > 0 &&
          !capabilities.toolCalls) ||
        (request.stream === true && !capabilities.streaming)
      ) {
        return yield* modelAdapterError("unsupported-operation");
      }
      if (Buffer.byteLength(encoded) > capabilities.maxInputBytes) {
        return yield* modelAdapterError("invalid-request");
      }
      return yield* generate(request).pipe(
        Effect.timeoutOrElse({
          duration: request.timeoutMs ?? 5000,
          orElse: () => Effect.fail(modelAdapterError("timeout")),
        })
      );
    });
