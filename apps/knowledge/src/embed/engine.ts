/**
 * The batch engine: bounded concurrency, a per-attempt timeout, and
 * exponential-backoff retries around one provider. Providers embed a batch;
 * this module decides how the batch is sized, paced, and retried.
 *
 * A failure belongs to the inputs that caused it. An unusable input or
 * vector fails only its own chunk, and a failed request fails only its
 * batchmates, never the whole run: ingest persists the text rows regardless
 * so BM25 still sees them.
 */

import { Data, Duration, Effect, Schedule, Schema } from "effect";

import { DEFAULT_MAX_CHARS } from "../chunk/index.ts";
import {
  DEFAULT_EMBEDDING_DIMENSIONS,
  embeddingProviderError,
  embeddingVectorProblem,
  isRetryableEmbeddingError,
} from "./providers.ts";
import type {
  EmbeddingEnv,
  EmbeddingProvider,
  EmbeddingProviderError,
} from "./providers.ts";

// The defaults the old embedder shipped. They are part of the worker's
// published configuration, so they stay stable across the port.
const DEFAULT_BASE_DELAY_MS = 250;
const DEFAULT_BATCH_SIZE = 32;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_TIMEOUT_MS = 30_000;

export const EmbeddingEngineErrorKindSchema = Schema.Literals([
  "dimensions",
  "options",
]);
export type EmbeddingEngineErrorKind =
  typeof EmbeddingEngineErrorKindSchema.Type;

// Configuration that cannot be applied is the caller's mistake, not a
// transport failure: it must not be retried and must never reach a provider.
export class EmbeddingEngineError extends Data.TaggedError(
  "EmbeddingEngineError"
)<{
  readonly kind: EmbeddingEngineErrorKind;
  readonly message: string;
}> {}

const engineError = (
  kind: EmbeddingEngineErrorKind,
  message: string
): EmbeddingEngineError => new EmbeddingEngineError({ kind, message });

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));
const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const readLimit = (
  value: number | undefined,
  fallback: number,
  label: string,
  schema: typeof PositiveInt | typeof NonNegativeInt
): Effect.Effect<number, EmbeddingEngineError> =>
  Schema.decodeUnknownEffect(schema)(value ?? fallback).pipe(
    Effect.mapError(() =>
      engineError("options", `${label} must be a valid integer limit`)
    )
  );

export interface EmbeddingWorkerOptions {
  /** Default 250. */
  readonly baseDelayMs?: number;
  /** Default 32. */
  readonly batchSize?: number;
  /** Max in-flight requests. Default 4. */
  readonly concurrency?: number;
  /** The `chunks` column's `vector(N)`; a mismatched provider is refused. */
  readonly dbDimensions?: number;
  readonly maxChars?: number;
  /** Retries after the first attempt. Default 3. */
  readonly maxRetries?: number;
  readonly provider: EmbeddingProvider;
  /** Per attempt. Default 30_000. */
  readonly timeoutMs?: number;
}

export interface EmbeddingWorkerConfig {
  readonly baseDelayMs: number;
  readonly batchSize: number;
  readonly concurrency: number;
  readonly dbDimensions: number;
  readonly maxChars: number;
  readonly maxRetries: number;
  readonly provider: EmbeddingProvider;
  readonly timeoutMs: number;
}

/** Both maps are keyed by input index. */
export interface EmbedBatchOutcome {
  readonly embeddings: Map<number, readonly number[]>;
  readonly failures: Map<number, string>;
}

/**
 * Resolves explicit overrides against the published defaults and refuses a
 * provider whose width does not match the stored column: writing vectors of
 * another width into `vector(N)` would either fail or corrupt distance, so a
 * second model needs its own column and a re-embed backfill first.
 */
export const resolveEmbeddingWorkerConfig = (
  options: EmbeddingWorkerOptions
): Effect.Effect<EmbeddingWorkerConfig, EmbeddingEngineError> =>
  Effect.gen(function* resolveConfig() {
    const dbDimensions = yield* readLimit(
      options.dbDimensions,
      DEFAULT_EMBEDDING_DIMENSIONS,
      "dbDimensions",
      PositiveInt
    );
    const { provider } = options;
    if (provider.dimensions !== dbDimensions) {
      return yield* engineError(
        "dimensions",
        `the ${provider.name}/${provider.model} provider produces ${provider.dimensions} dimensions but the chunks column is vector(${dbDimensions}) — a different dimension needs its own column and migration plus a re-embed backfill (ADR-002 D6/D10), not vectors written into this column`
      );
    }
    const baseDelayMs = yield* readLimit(
      options.baseDelayMs,
      DEFAULT_BASE_DELAY_MS,
      "baseDelayMs",
      NonNegativeInt
    );
    const batchSize = yield* readLimit(
      options.batchSize,
      DEFAULT_BATCH_SIZE,
      "batchSize",
      PositiveInt
    );
    const concurrency = yield* readLimit(
      options.concurrency,
      DEFAULT_CONCURRENCY,
      "concurrency",
      PositiveInt
    );
    const maxChars = yield* readLimit(
      options.maxChars,
      DEFAULT_MAX_CHARS,
      "maxChars",
      PositiveInt
    );
    const maxRetries = yield* readLimit(
      options.maxRetries,
      DEFAULT_MAX_RETRIES,
      "maxRetries",
      NonNegativeInt
    );
    const timeoutMs = yield* readLimit(
      options.timeoutMs,
      DEFAULT_TIMEOUT_MS,
      "timeoutMs",
      PositiveInt
    );
    return {
      baseDelayMs,
      batchSize,
      concurrency,
      dbDimensions,
      maxChars,
      maxRetries,
      provider,
      timeoutMs,
    };
  });

export interface EmbedRetryOptions {
  readonly baseDelayMs?: number;
  readonly maxRetries?: number;
  readonly timeoutMs?: number;
}

const RetryOptionsSchema = Schema.Struct({
  baseDelayMs: NonNegativeInt,
  maxRetries: NonNegativeInt,
  timeoutMs: PositiveInt,
});

const retryOptionsError = (error: {
  readonly message: string;
}): EmbeddingProviderError =>
  embeddingProviderError(
    "config",
    `the embedding retry options are invalid: ${error.message}`
  );

// A malformed retry option is a configuration failure, so it reuses the
// provider's `config` kind and is never retried.
const resolveRetryOptions = (
  options: EmbedRetryOptions
): Effect.Effect<
  {
    readonly baseDelayMs: number;
    readonly maxRetries: number;
    readonly timeoutMs: number;
  },
  EmbeddingProviderError
> =>
  Schema.decodeUnknownEffect(RetryOptionsSchema)({
    baseDelayMs: options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS,
    maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  }).pipe(Effect.mapError(retryOptionsError));

/**
 * One provider request with per-attempt timeout and exponential backoff.
 * Only failures the provider marks retryable are retried; a protocol or
 * configuration error surfaces on the first attempt.
 */
export const embedWithRetries = (
  provider: EmbeddingProvider,
  inputs: readonly string[],
  options: EmbedRetryOptions = {}
): Effect.Effect<readonly (readonly number[])[], EmbeddingProviderError> =>
  Effect.gen(function* embedWithBackoff() {
    const retry = yield* resolveRetryOptions(options);
    const attempt = provider.embed(inputs).pipe(
      Effect.timeout(Duration.millis(retry.timeoutMs)),
      Effect.catchTag("TimeoutError", () =>
        Effect.fail(
          embeddingProviderError("network", "the embedding request timed out", {
            retryable: true,
          })
        )
      )
    );
    return yield* Effect.retry(attempt, {
      schedule: Schedule.exponential(Duration.millis(retry.baseDelayMs)),
      times: retry.maxRetries,
      while: (error) => isRetryableEmbeddingError(error),
    });
  });

/**
 * Embeds `texts` in order-sized batches at `config.concurrency`, recording a
 * vector or a failure reason per input index. Empty text never reaches the
 * provider. Batch isolation means one poison batch preserves every other
 * batch's vectors.
 */
export const embedChunkTexts = (
  texts: readonly string[],
  config: EmbeddingWorkerConfig
): Effect.Effect<EmbedBatchOutcome> =>
  Effect.gen(function* embedBatches() {
    const embeddings = new Map<number, readonly number[]>();
    const failures = new Map<number, string>();
    const validIndexes: number[] = [];
    for (const [index, text] of texts.entries()) {
      if (text.trim().length === 0) {
        failures.set(index, "chunk text is empty");
        continue;
      }
      validIndexes.push(index);
    }
    const batches: number[][] = [];
    for (
      let start = 0;
      start < validIndexes.length;
      start += config.batchSize
    ) {
      batches.push(validIndexes.slice(start, start + config.batchSize));
    }
    yield* Effect.forEach(
      batches,
      (batch) =>
        embedWithRetries(
          config.provider,
          batch.map((index) => texts[index] ?? ""),
          {
            baseDelayMs: config.baseDelayMs,
            maxRetries: config.maxRetries,
            timeoutMs: config.timeoutMs,
          }
        ).pipe(
          Effect.matchEffect({
            onFailure: (error) =>
              Effect.sync(() => {
                const reason = `embedding request failed after ${config.maxRetries + 1} attempts: ${error.message}`;
                for (const index of batch) {
                  failures.set(index, reason);
                }
              }),
            onSuccess: (vectors) =>
              Effect.sync(() => {
                for (const [position, index] of batch.entries()) {
                  const vector = vectors[position];
                  if (vector === undefined) {
                    failures.set(index, "embedding is not an array");
                    continue;
                  }
                  const problem = embeddingVectorProblem(
                    vector,
                    config.provider.dimensions
                  );
                  if (problem !== null) {
                    failures.set(index, problem);
                    continue;
                  }
                  embeddings.set(index, vector);
                }
              }),
          })
        ),
      { concurrency: config.concurrency, discard: true }
    );
    return { embeddings, failures };
  });

const readEnvLimit = (
  raw: string | undefined,
  fallback: number,
  label: string,
  schema: typeof PositiveInt | typeof NonNegativeInt
): Effect.Effect<number, EmbeddingEngineError> => {
  if (raw === undefined || raw.trim() === "") {
    return Effect.succeed(fallback);
  }
  return Schema.decodeUnknownEffect(schema)(Number(raw)).pipe(
    Effect.mapError(() =>
      engineError("options", `${label} must be a valid integer limit`)
    )
  );
};

/**
 * Reads the worker's environment overrides. The provider is resolved first
 * because the fake and HTTP providers live behind different requirements;
 * the rest of the limits are plain numbers.
 */
export const embeddingWorkerConfigFromEnv = (
  env: EmbeddingEnv,
  provider: EmbeddingProvider
): Effect.Effect<EmbeddingWorkerConfig, EmbeddingEngineError> =>
  Effect.gen(function* configFromEnv() {
    const baseDelayMs = yield* readEnvLimit(
      env.KNOWLEDGE_EMBEDDING_BASE_DELAY_MS,
      DEFAULT_BASE_DELAY_MS,
      "KNOWLEDGE_EMBEDDING_BASE_DELAY_MS",
      NonNegativeInt
    );
    const batchSize = yield* readEnvLimit(
      env.KNOWLEDGE_EMBEDDING_BATCH_SIZE,
      DEFAULT_BATCH_SIZE,
      "KNOWLEDGE_EMBEDDING_BATCH_SIZE",
      PositiveInt
    );
    const concurrency = yield* readEnvLimit(
      env.KNOWLEDGE_EMBEDDING_CONCURRENCY,
      DEFAULT_CONCURRENCY,
      "KNOWLEDGE_EMBEDDING_CONCURRENCY",
      PositiveInt
    );
    const maxRetries = yield* readEnvLimit(
      env.KNOWLEDGE_EMBEDDING_MAX_RETRIES,
      DEFAULT_MAX_RETRIES,
      "KNOWLEDGE_EMBEDDING_MAX_RETRIES",
      NonNegativeInt
    );
    const timeoutMs = yield* readEnvLimit(
      env.KNOWLEDGE_EMBEDDING_TIMEOUT_MS,
      DEFAULT_TIMEOUT_MS,
      "KNOWLEDGE_EMBEDDING_TIMEOUT_MS",
      PositiveInt
    );
    return yield* resolveEmbeddingWorkerConfig({
      baseDelayMs,
      batchSize,
      concurrency,
      maxRetries,
      provider,
      timeoutMs,
    });
  });
