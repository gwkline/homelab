/**
 * Embedding providers: the deterministic fake used by tests and the
 * OpenAI-compatible HTTP client used by the sidecar.
 *
 * The provider dimension must match the `chunks` column's `vector(N)`; a
 * different model dimension needs its own column and a re-embed backfill.
 * Every failure is a typed `EmbeddingProviderError`, and every response is
 * decoded with `Schema` before a vector is handed to the engine.
 */

import { createHash } from "node:crypto";

import { Data, Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

// The model the chunks were embedded with and the width of the stored
// column. They live here because the provider owns both the model tag it
// persists and the dimension it must produce.
export const DEFAULT_EMBEDDING_MODEL = "BAAI/bge-small-en-v1.5";
export const DEFAULT_EMBEDDING_DIMENSIONS = 384;

export const EmbeddingProviderNameSchema = Schema.Literals([
  "fake",
  "openai-compatible",
]);
export type EmbeddingProviderName = typeof EmbeddingProviderNameSchema.Type;

// The failure kinds the engine branches on. Configuration and protocol
// mistakes are permanent; reaching the provider is worth another attempt.
export const EmbeddingFailureKindSchema = Schema.Literals([
  "config",
  "decode",
  "http",
  "network",
  "rate-limit",
  "server",
]);
export type EmbeddingFailureKind = typeof EmbeddingFailureKindSchema.Type;

export class EmbeddingProviderError extends Data.TaggedError(
  "EmbeddingProviderError"
)<{
  readonly kind: EmbeddingFailureKind;
  readonly message: string;
  readonly retryable: boolean;
  readonly status: number | null;
}> {}

export interface EmbeddingProviderErrorOptions {
  readonly retryable?: boolean;
  readonly status?: number | null;
}

const RETRYABLE_KINDS: ReadonlySet<EmbeddingFailureKind> = new Set([
  "network",
  "rate-limit",
  "server",
]);

export const embeddingProviderError = (
  kind: EmbeddingFailureKind,
  message: string,
  options: EmbeddingProviderErrorOptions = {}
): EmbeddingProviderError =>
  new EmbeddingProviderError({
    kind,
    message,
    retryable: options.retryable ?? RETRYABLE_KINDS.has(kind),
    status: options.status ?? null,
  });

/** A retryable failure is one the same request may survive. */
export const isRetryableEmbeddingError = (
  error: EmbeddingProviderError
): boolean => error.retryable;

export interface EmbeddingProvider {
  readonly dimensions: number;
  /** Persisted on every chunk this provider embeds. */
  readonly model: string;
  readonly name: EmbeddingProviderName;
  /** One request; returns one vector per input, in order. */
  readonly embed: (
    inputs: readonly string[]
  ) => Effect.Effect<readonly (readonly number[])[], EmbeddingProviderError>;
}

const Dimensions = Schema.Int.check(Schema.isGreaterThan(0));
const FAKE_MODEL_PREFIX = "fake/";

/** The model tag fake vectors are stored under. */
export const fakeEmbeddingModel = (dimensions: number): string =>
  `${FAKE_MODEL_PREFIX}${dimensions}`;

export const isFakeEmbeddingProvider = (
  provider: EmbeddingProvider
): boolean => {
  const { name } = provider;
  return name === "fake";
};

const FakeModel = Schema.NonEmptyString.check(
  Schema.makeFilter((model) =>
    model.startsWith(FAKE_MODEL_PREFIX)
      ? []
      : [`model must start with ${FAKE_MODEL_PREFIX}`]
  )
);

const FakeConfig = Schema.Struct({
  dimensions: Dimensions,
  model: FakeModel,
});

const decodeConfigError =
  (message: string): ((error: unknown) => EmbeddingProviderError) =>
  () =>
    embeddingProviderError("config", message);

const fakeVector = (
  tag: string,
  dimensions: number,
  input: string
): number[] => {
  const vector: number[] = [];
  let block = 0;
  while (vector.length < dimensions) {
    const digest = createHash("sha256")
      .update(`${tag}\u0000${input}\u0000${block}`, "utf-8")
      .digest();
    for (let offset = 0; offset + 1 < digest.length; offset += 2) {
      if (vector.length === dimensions) {
        break;
      }
      const unit = digest.readUInt16LE(offset);
      vector.push((unit / 65_535) * 2 - 1);
    }
    block += 1;
  }
  let sumOfSquares = 0;
  for (const value of vector) {
    sumOfSquares += value * value;
  }
  const norm = Math.sqrt(sumOfSquares);
  if (norm === 0) {
    const unitVector: number[] = Array.from({ length: dimensions }, () => 0);
    unitVector[0] = 1;
    return unitVector;
  }
  return vector.map((value) => value / norm);
};

/**
 * Deterministic sha256-derived unit vectors for tests; never for real
 * retrieval. The model tag must sit under `fake/`, so stored fake vectors
 * can never pass for a real model's and a re-embed always replaces them.
 */
export const createFakeEmbeddingProvider = (
  model?: string,
  dimensions: number = DEFAULT_EMBEDDING_DIMENSIONS
): Effect.Effect<EmbeddingProvider, EmbeddingProviderError> =>
  Effect.gen(function* fakeProvider() {
    const tag = model ?? fakeEmbeddingModel(dimensions);
    if (!tag.startsWith(FAKE_MODEL_PREFIX)) {
      return yield* embeddingProviderError(
        "config",
        `the fake provider model ${JSON.stringify(tag)} must start with ${FAKE_MODEL_PREFIX}`
      );
    }
    const config = yield* Schema.decodeUnknownEffect(FakeConfig)({
      dimensions,
      model: tag,
    }).pipe(
      Effect.mapError(
        decodeConfigError(
          "the fake embedding provider configuration is invalid"
        )
      )
    );
    return {
      dimensions: config.dimensions,
      embed: (inputs) =>
        Effect.succeed(
          inputs.map((input) =>
            fakeVector(config.model, config.dimensions, input)
          )
        ),
      model: config.model,
      name: "fake",
    };
  });

const OpenAICompatibleConfig = Schema.Struct({
  apiKey: Schema.optional(Schema.Redacted(Schema.NonEmptyString)),
  baseUrl: Schema.NonEmptyString,
  dimensions: Dimensions,
  model: Schema.NonEmptyString,
}).check(
  Schema.makeFilter((config) => {
    try {
      const { protocol } = new URL(config.baseUrl);
      return protocol === "http:" || protocol === "https:"
        ? []
        : [`baseUrl must be http(s), got ${protocol}`];
    } catch {
      return ["baseUrl is not a valid URL"];
    }
  })
);

const EmbeddingsResponse = Schema.Struct({
  data: Schema.Array(Schema.Struct({ embedding: Schema.Array(Schema.Finite) })),
});

export interface OpenAICompatibleProviderOptions {
  readonly apiKey?: string;
  /** API root; `/embeddings` is appended. */
  readonly baseUrl: string;
  readonly dimensions: number;
  readonly model: string;
}

const withoutTrailingSlash = (url: string): string => url.replace(/\/+$/u, "");

const statusKind = (status: number): EmbeddingFailureKind => {
  if (status === 429) {
    return "rate-limit";
  }
  return status >= 500 ? "server" : "http";
};

const isRetryStatus = (status: number): boolean =>
  status === 408 || status === 429 || status >= 500;

const providerConfigError = decodeConfigError(
  "the openai-compatible embedding provider configuration is invalid"
);

/**
 * An OpenAI-compatible `/embeddings` client. A short or misshapen response
 * is a provider error, never a partial result: the caller's chunk indexes
 * would silently shift otherwise.
 */
export const createOpenAICompatibleProvider = (
  options: OpenAICompatibleProviderOptions
): Effect.Effect<
  EmbeddingProvider,
  EmbeddingProviderError,
  HttpClient.HttpClient
> =>
  Effect.gen(function* openAiCompatibleProvider() {
    const config = yield* Schema.decodeUnknownEffect(OpenAICompatibleConfig)({
      baseUrl: options.baseUrl,
      dimensions: options.dimensions,
      model: options.model,
      ...(options.apiKey === undefined
        ? {}
        : { apiKey: Redacted.make(options.apiKey) }),
    }).pipe(Effect.mapError(providerConfigError));
    const client = yield* HttpClient.HttpClient;
    const url = new URL(
      `${withoutTrailingSlash(config.baseUrl)}/embeddings`
    ).toString();
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (config.apiKey !== undefined) {
      headers.authorization = `Bearer ${Redacted.value(config.apiKey)}`;
    }

    const embed = (
      inputs: readonly string[]
    ): Effect.Effect<readonly (readonly number[])[], EmbeddingProviderError> =>
      Effect.gen(function* embedInputs() {
        const request = yield* HttpClientRequest.post(url).pipe(
          HttpClientRequest.setHeaders(headers),
          HttpClientRequest.bodyJson({ input: inputs, model: config.model }),
          Effect.mapError(
            decodeConfigError("the embedding request body cannot be encoded")
          )
        );
        const response = yield* client
          .execute(request)
          .pipe(
            Effect.mapError(() =>
              embeddingProviderError(
                "network",
                "cannot reach the embedding provider"
              )
            )
          );
        const { status } = response;
        if (status < 200 || status >= 300) {
          return yield* embeddingProviderError(
            statusKind(status),
            `embedding provider returned HTTP ${status}`,
            { retryable: isRetryStatus(status), status }
          );
        }
        const payload = yield* HttpClientResponse.schemaBodyJson(
          EmbeddingsResponse
        )(response).pipe(
          Effect.mapError(() =>
            embeddingProviderError(
              "decode",
              "the embedding provider returned a malformed answer",
              { retryable: true }
            )
          )
        );
        if (payload.data.length !== inputs.length) {
          return yield* embeddingProviderError(
            "decode",
            `embedding provider returned ${payload.data.length} vectors for ${inputs.length} inputs`,
            { retryable: true }
          );
        }
        return payload.data.map((entry) => entry.embedding);
      });

    return {
      dimensions: config.dimensions,
      embed,
      model: config.model,
      name: "openai-compatible",
    };
  });

export type EmbeddingEnv = Readonly<Record<string, string | undefined>>;

const EmbeddingEnvProvider = Schema.Literals(["fake", "openai"]);

const envInt = (
  raw: string | undefined,
  fallback: number,
  label: string
): Effect.Effect<number, EmbeddingProviderError> => {
  if (raw === undefined || raw.trim() === "") {
    return Effect.succeed(fallback);
  }
  return Schema.decodeUnknownEffect(Dimensions)(Number(raw)).pipe(
    Effect.mapError(() =>
      embeddingProviderError("config", `${label} must be a positive integer`)
    )
  );
};

/**
 * `KNOWLEDGE_EMBEDDING_PROVIDER` is `fake` (default) or `openai`. The fake
 * provider ignores `KNOWLEDGE_EMBEDDING_MODEL` and tags its vectors
 * `fake/<dims>`; retrieval serves BM25 only while it is configured.
 */
export const embeddingProviderFromEnv = (
  env: EmbeddingEnv = process.env
): Effect.Effect<
  EmbeddingProvider,
  EmbeddingProviderError,
  HttpClient.HttpClient
> =>
  Effect.gen(function* providerFromEnv() {
    const raw = env.KNOWLEDGE_EMBEDDING_PROVIDER ?? "fake";
    const kind = yield* Schema.decodeUnknownEffect(EmbeddingEnvProvider)(
      raw
    ).pipe(
      Effect.mapError(() =>
        embeddingProviderError(
          "config",
          `unknown KNOWLEDGE_EMBEDDING_PROVIDER ${JSON.stringify(raw)} (expected "fake" or "openai")`
        )
      )
    );
    const dimensions = yield* envInt(
      env.KNOWLEDGE_EMBEDDING_DIMENSIONS,
      DEFAULT_EMBEDDING_DIMENSIONS,
      "KNOWLEDGE_EMBEDDING_DIMENSIONS"
    );
    if (kind === "fake") {
      return yield* createFakeEmbeddingProvider(
        fakeEmbeddingModel(dimensions),
        dimensions
      );
    }
    const baseUrl = env.KNOWLEDGE_EMBEDDING_BASE_URL;
    if (baseUrl === undefined || baseUrl.trim() === "") {
      return yield* embeddingProviderError(
        "config",
        "KNOWLEDGE_EMBEDDING_BASE_URL is required when KNOWLEDGE_EMBEDDING_PROVIDER=openai"
      );
    }
    const apiKey = env.KNOWLEDGE_EMBEDDING_API_KEY;
    return yield* createOpenAICompatibleProvider({
      baseUrl,
      dimensions,
      model: env.KNOWLEDGE_EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODEL,
      // A blank variable is how a manifest says the endpoint needs no key.
      ...(apiKey === undefined || apiKey.trim() === "" ? {} : { apiKey }),
    });
  });

/** Returns the failure reason, or null when the vector is usable. */
export const embeddingVectorProblem = (
  vector: unknown,
  dimensions: number
): string | null => {
  if (!Array.isArray(vector)) {
    return "embedding is not an array";
  }
  if (vector.length !== dimensions) {
    return `embedding has ${vector.length} dimensions, expected ${dimensions}`;
  }
  let sumOfSquares = 0;
  for (const [index, value] of vector.entries()) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return `embedding entry ${index} is not a finite number`;
    }
    sumOfSquares += value * value;
  }
  if (sumOfSquares === 0) {
    return "embedding is a zero vector; cosine distance is undefined";
  }
  return null;
};
