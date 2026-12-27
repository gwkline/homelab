import { Buffer } from "node:buffer";

import { Effect, Schema } from "effect";

import { modelResultFields } from "./contract.ts";
import type {
  ModelAdapterService,
  ModelCapabilities,
  ModelIdentity,
  ModelRequest,
} from "./contract.ts";
import { modelAdapterError } from "./errors.ts";
import { checkedGenerate, defaultCapabilities } from "./request.ts";

interface FakeOptions {
  readonly identity?: ModelIdentity;
  readonly capabilities?: ModelCapabilities;
  readonly delayMs?: (request: ModelRequest) => number;
  readonly respond: (request: ModelRequest) => unknown;
}

const decodePayload = Schema.decodeUnknownEffect(
  Schema.Struct(modelResultFields)
);

export const makeFakeAdapter = ({
  identity = {
    adapterId: "fake",
    adapterVersion: "1",
    modelId: "synthetic",
    modelVersion: "1",
    provider: "in-memory",
  },
  capabilities = defaultCapabilities,
  delayMs,
  respond,
}: FakeOptions): ModelAdapterService => ({
  capabilities,
  generate: checkedGenerate(capabilities, (request) =>
    Effect.gen(function* () {
      const delay = delayMs?.(request) ?? 0;
      if (delay > 0) {
        yield* Effect.sleep(delay);
      }
      const response = yield* Effect.try({
        catch: () => modelAdapterError("malformed-response"),
        try: () => respond(request),
      });
      const payload = yield* decodePayload(response).pipe(
        Effect.mapError(() => modelAdapterError("malformed-response"))
      );
      if (Buffer.byteLength(payload.text) > capabilities.maxOutputBytes) {
        return yield* modelAdapterError("response-too-large");
      }
      return { ...payload, identity };
    })
  ),
  identity,
});
