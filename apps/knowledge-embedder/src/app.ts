/**
 * OpenAI-compatible `/embeddings` surface for the knowledge services. The
 * caller is `src/embedder.ts` in apps/knowledge (`createOpenAICompatibleProvider`),
 * so the response contract is exactly what that provider parses: a `data`
 * array with one `embedding` per input, in order. No auth — ingress is
 * NetworkPolicy-gated to the knowledge-ingest and knowledge-retrieval pods,
 * and the sidecar holds no state worth protecting with a token it would have
 * to share with its only two callers anyway.
 */

import { Clock, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import type { HttpServerRequest } from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

import type { Logger } from "./log.ts";

export interface EmbedderDeps {
  /** One vector per input, in order. */
  embed: (inputs: string[]) => Promise<number[][]>;
  /** /readyz answers 503 until the model has loaded. */
  isReady: () => boolean;
  logger: Logger;
  /** The model string callers must send; stored on every chunk they embed. */
  model: string;
  /** Refused before any inference; the knowledge engine batches at most 32. */
  maxBatch: number;
}

const OkStatus = Schema.Struct({ status: Schema.Literals(["ok"]) });
const LoadingStatus = Schema.Struct({
  status: Schema.Literals(["loading"]),
});

const BadRequestCodes = Schema.Literals([
  "invalid_json",
  "invalid_request",
  "invalid_input",
  "unknown_model",
  "batch_too_large",
]);

const BadRequest = Schema.Struct({
  error: Schema.Struct({
    code: BadRequestCodes,
    message: Schema.String,
  }),
}).pipe(HttpApiSchema.status(400));

const EmbedFailure = Schema.Struct({
  error: Schema.Struct({
    code: Schema.Literals(["embed_failed"]),
    message: Schema.String,
  }),
}).pipe(HttpApiSchema.status(500));

const Unready = LoadingStatus.pipe(HttpApiSchema.status(503));

const Embedding = Schema.Struct({
  embedding: Schema.Array(Schema.Finite),
  index: Schema.Int,
});

const EmbedResponse = Schema.Struct({
  data: Schema.Array(Embedding),
  model: Schema.String,
  usage: Schema.Struct({
    prompt_tokens: Schema.Int,
    total_tokens: Schema.Int,
  }),
});

const EmbedderGroup = HttpApiGroup.make("embedder").add(
  HttpApiEndpoint.get("health", "/healthz", { success: OkStatus }),
  HttpApiEndpoint.get("ready", "/readyz", {
    error: Unready,
    success: OkStatus,
  }),
  HttpApiEndpoint.post("embeddings", "/embeddings", {
    error: [BadRequest, EmbedFailure],
    success: EmbedResponse,
  })
);

export const EmbedderApi =
  HttpApi.make("knowledge-embedder").add(EmbedderGroup);

type BadRequestCode = typeof BadRequestCodes.Type;

interface BadRequestValue {
  readonly error: { readonly code: BadRequestCode; readonly message: string };
}

interface EmbedFailureValue {
  readonly error: { readonly code: "embed_failed"; readonly message: string };
}

const badRequest = (
  code: BadRequestCode,
  message: string
): BadRequestValue => ({
  error: { code, message },
});

const embedFailure = (message: string): EmbedFailureValue => ({
  error: { code: "embed_failed", message },
});

const okStatus = (): typeof OkStatus.Type => ({ status: "ok" });

const loadingStatus = (): typeof LoadingStatus.Type => ({ status: "loading" });

// JSON parsing stays inside the schema layer: the body is text at the HTTP
// boundary and `fromJsonString` turns it into the unknown value the next
// schema narrows, so invalid JSON and a non-object body keep distinct codes.
const JsonValue = Schema.fromJsonString(Schema.Unknown);
const JsonObject = Schema.Record(Schema.String, Schema.Unknown);

/** OpenAI accepts one string or an array; the provider always sends arrays. */
const Input = Schema.Union([
  Schema.NonEmptyString,
  Schema.NonEmptyArray(Schema.String),
]);

const parseBody = (
  text: string
): Effect.Effect<Record<string, unknown>, BadRequestValue> =>
  Effect.gen(function* buildBody() {
    const value = yield* Schema.decodeUnknownEffect(JsonValue)(text).pipe(
      Effect.mapError(() =>
        badRequest("invalid_json", "request body is not valid JSON")
      )
    );
    return yield* Schema.decodeUnknownEffect(JsonObject)(value).pipe(
      Effect.mapError(() =>
        badRequest("invalid_request", "request body must be a JSON object")
      )
    );
  });

const readInputs = (
  body: Record<string, unknown>
): Effect.Effect<string[], BadRequestValue> =>
  Schema.decodeUnknownEffect(Input)(body["input"]).pipe(
    Effect.mapError(() =>
      badRequest(
        "invalid_input",
        "input must be a non-empty string or an array of non-empty strings"
      )
    ),
    Effect.map((input) => (typeof input === "string" ? [input] : [...input]))
  );

// ~4 characters per token; only the caller's usage display ever reads it.
const estimateTokens = (inputs: string[]): number =>
  inputs.reduce((sum, input) => sum + Math.ceil(input.length / 4), 0);

const handleEmbeddings = (
  deps: EmbedderDeps,
  request: HttpServerRequest.HttpServerRequest
): Effect.Effect<
  typeof EmbedResponse.Type,
  BadRequestValue | EmbedFailureValue
> =>
  Effect.gen(function* handleEmbeddingsEffect() {
    const text = yield* request.text.pipe(
      Effect.mapError(() =>
        badRequest("invalid_json", "request body is not valid JSON")
      )
    );
    const body = yield* parseBody(text);
    const inputs = yield* readInputs(body);
    if (body["model"] !== deps.model) {
      return yield* Effect.fail(
        badRequest(
          "unknown_model",
          `model must be ${JSON.stringify(deps.model)}, got ${JSON.stringify(body["model"])}`
        )
      );
    }
    if (inputs.length > deps.maxBatch) {
      return yield* Effect.fail(
        badRequest(
          "batch_too_large",
          `input has ${inputs.length} entries; the limit is ${deps.maxBatch}`
        )
      );
    }

    const startedAt = yield* Clock.currentTimeMillis;
    const vectors = yield* Effect.tryPromise({
      catch: (error) => error,
      try: () => deps.embed(inputs),
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* reportEmbedFailure() {
          const failedAt = yield* Clock.currentTimeMillis;
          // The reason stays in the server log; callers get a stable message.
          deps.logger.error("embedding failed", {
            count: inputs.length,
            ms: failedAt - startedAt,
            reason: error instanceof Error ? error.message : String(error),
          });
          return yield* Effect.fail(
            embedFailure("the embedding model failed; see the server logs")
          );
        })
      )
    );
    const finishedAt = yield* Clock.currentTimeMillis;
    const tokens = estimateTokens(inputs);
    const data = vectors.map((embedding, index) => ({ embedding, index }));
    deps.logger.info("embedded", {
      count: inputs.length,
      dims: (vectors[0] ?? []).length,
      ms: finishedAt - startedAt,
    });
    return {
      data,
      model: deps.model,
      usage: { prompt_tokens: tokens, total_tokens: tokens },
    };
  });

const EmbedderGroupLayer = (deps: EmbedderDeps) =>
  HttpApiBuilder.group(EmbedderApi, "embedder", (handlers) =>
    handlers
      .handle("health", () => Effect.succeed(okStatus()))
      .handle("ready", () =>
        deps.isReady()
          ? Effect.succeed(okStatus())
          : Effect.fail(loadingStatus())
      )
      .handle("embeddings", ({ request }) => handleEmbeddings(deps, request))
  );

export interface EmbedderApp {
  readonly dispose: () => Promise<void>;
  readonly fetch: (request: globalThis.Request) => Promise<globalThis.Response>;
  readonly request: (
    path: string,
    init?: RequestInit
  ) => Promise<globalThis.Response>;
}

export const createApp = (deps: EmbedderDeps): EmbedderApp => {
  const appLayer = HttpApiBuilder.layer(EmbedderApi).pipe(
    Layer.provide(EmbedderGroupLayer(deps)),
    Layer.provide(HttpServer.layerServices)
  );
  const web = HttpRouter.toWebHandler(appLayer, { disableLogger: true });
  return {
    dispose: web.dispose,
    fetch: web.handler,
    request: (path, init) =>
      web.handler(new Request(new URL(path, "http://localhost"), init)),
  };
};
