import { readFileSync } from "node:fs";

import { Data, Effect, Result, Schema } from "effect";

import {
  DEFAULT_SOURCE_URL_PREFIXES,
  sourceUrlPrefixesFromEnv,
} from "./source-url.ts";

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

export const PoolConfigSchema = Schema.Struct({
  /** The server cancels any statement running longer than this. */
  max: PositiveInt,
  statementTimeoutMs: PositiveInt,
});
export type PoolConfig = typeof PoolConfigSchema.Type;

export const WorkerConfigSchema = Schema.Struct({
  claimBatchSize: PositiveInt,
  heartbeatIntervalMs: PositiveInt,
  jobRetentionDays: PositiveInt,
  leaseSeconds: PositiveInt,
  maxAttempts: PositiveInt,
  pollIntervalMs: PositiveInt,
  pruneIntervalMs: PositiveInt,
  retryBaseMs: PositiveInt,
  retryMaxMs: PositiveInt,
}).check(
  // Backoff that starts above its ceiling would retry later than configured
  // and drift permanently; a config that cannot describe its own retries is
  // an issue, not a value to normalise.
  Schema.makeFilter((worker) =>
    worker.retryMaxMs >= worker.retryBaseMs
      ? []
      : ["retryMaxMs must not be below retryBaseMs"]
  )
);
export type WorkerConfig = typeof WorkerConfigSchema.Type;

const isNormalizedHttpsPrefix = (prefix: string): boolean => {
  if (!prefix.endsWith("/")) {
    return false;
  }
  try {
    const url = new URL(prefix);
    return url.protocol === "https:" && url.href === prefix;
  } catch {
    return false;
  }
};

const SourceUrlPrefix = Schema.String.check(
  Schema.makeFilter(isNormalizedHttpsPrefix, {
    expected: 'a normalized https URL ending in "/"',
  })
);

export const IngestConfigSchema = Schema.Struct({
  /** Apply pending schema migrations at startup; the only place DDL runs. */
  applySchemaOnBoot: Schema.Boolean,
  /** Postgres connection string; null runs the in-memory store (dev/tests). */
  databaseUrl: Schema.NullOr(Schema.NonEmptyString),
  pool: PoolConfigSchema,
  port: PositiveInt,
  /** Source URLs must start with one of these https prefixes. */
  sourceUrlPrefixes: Schema.Array(SourceUrlPrefix),
  /**
   * How often ingest enqueues GitHub source syncs. Zero disables the loop
   * so a test or a one-shot process does not keep scheduling.
   */
  syncIntervalMs: Schema.Natural,
  /** Secret-backed bearer token (required; the service fails closed). */
  token: Schema.NonEmptyString,
  worker: WorkerConfigSchema,
  workerEnabled: Schema.Boolean,
}).annotate({
  description:
    "The ingest service environment: HTTP and store settings plus the worker pool it runs.",
});
export type IngestConfig = typeof IngestConfigSchema.Type;

// The environment could not become a config: a missing token, a malformed
// number, or a prefix that is not a normalised https URL.
export class IngestConfigError extends Data.TaggedError("IngestConfigError")<{
  readonly message: string;
  readonly variable: string | null;
}> {}

export const CONFIG_DEFAULTS = {
  applySchemaOnBoot: true,
  claimBatchSize: 10,
  heartbeatIntervalMs: 15_000,
  jobRetentionDays: 14,
  leaseSeconds: 60,
  maxAttempts: 5,
  pollIntervalMs: 1000,
  poolMax: 5,
  port: 3100,
  pruneIntervalMs: 3_600_000,
  retryBaseMs: 1000,
  retryMaxMs: 60_000,
  statementTimeoutMs: 30_000,
  syncIntervalMs: 30 * 60 * 1000,
  workerEnabled: true,
} as const;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const positiveInt = (
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  { max = Number.POSITIVE_INFINITY }: { max?: number } = {}
): Result.Result<number, IngestConfigError> => {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") {
    return Result.succeed(fallback);
  }
  const value = Math.trunc(Number(raw));
  if (!Number.isInteger(value) || value <= 0 || value > max) {
    return Result.fail(
      new IngestConfigError({
        message: `${name} must be a positive integer${
          max === Number.POSITIVE_INFINITY ? "" : ` <= ${max}`
        }, got ${JSON.stringify(raw)}`,
        variable: name,
      })
    );
  }
  return Result.succeed(value);
};

// Fail closed: the service never starts without a secret-backed token.
const resolveToken = (
  env: Record<string, string | undefined>
): Result.Result<string, IngestConfigError> => {
  const inline = env.KNOWLEDGE_INGEST_TOKEN?.trim();
  if (inline !== undefined && inline !== "") {
    return Result.succeed(inline);
  }
  const file = env.KNOWLEDGE_INGEST_TOKEN_FILE?.trim();
  if (file !== undefined && file !== "") {
    try {
      const token = readFileSync(file, "utf-8").trim();
      if (token !== "") {
        return Result.succeed(token);
      }
    } catch (error) {
      return Result.fail(
        new IngestConfigError({
          message: `KNOWLEDGE_INGEST_TOKEN_FILE ${file} unreadable: ${messageOf(error)}`,
          variable: "KNOWLEDGE_INGEST_TOKEN_FILE",
        })
      );
    }
  }
  return Result.fail(
    new IngestConfigError({
      message:
        "no auth token configured: set KNOWLEDGE_INGEST_TOKEN or KNOWLEDGE_INGEST_TOKEN_FILE (secret-backed, required)",
      variable: null,
    })
  );
};

const nonNegativeInt = (
  env: Record<string, string | undefined>,
  name: string,
  fallback: number
): Result.Result<number, IngestConfigError> => {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") {
    return Result.succeed(fallback);
  }
  const value = Math.trunc(Number(raw));
  if (!Number.isInteger(value) || value < 0) {
    return Result.fail(
      new IngestConfigError({
        message: `${name} must be a non-negative integer, got ${JSON.stringify(raw)}`,
        variable: name,
      })
    );
  }
  return Result.succeed(value);
};

const resolveSourceUrlPrefixes = (
  env: Record<string, string | undefined>
): Result.Result<string[], IngestConfigError> => {
  try {
    return Result.succeed(sourceUrlPrefixesFromEnv(env));
  } catch (error) {
    return Result.fail(
      new IngestConfigError({
        message: messageOf(error),
        variable: "KNOWLEDGE_INGEST_SOURCE_URL_PREFIXES",
      })
    );
  }
};

const decodeIngestConfig = Schema.decodeUnknownResult(IngestConfigSchema);

const buildIngestConfig = (
  env: Record<string, string | undefined>
): Result.Result<IngestConfig, IngestConfigError> => {
  const token = resolveToken(env);
  if (Result.isFailure(token)) {
    return Result.fail(token.failure);
  }
  const prefixes = resolveSourceUrlPrefixes(env);
  if (Result.isFailure(prefixes)) {
    return Result.fail(prefixes.failure);
  }
  const syncIntervalMs = nonNegativeInt(
    env,
    "KNOWLEDGE_INGEST_SYNC_INTERVAL_MS",
    CONFIG_DEFAULTS.syncIntervalMs
  );
  if (Result.isFailure(syncIntervalMs)) {
    return Result.fail(syncIntervalMs.failure);
  }
  const numbers = Result.all({
    claimBatchSize: positiveInt(
      env,
      "KNOWLEDGE_INGEST_CLAIM_BATCH",
      CONFIG_DEFAULTS.claimBatchSize
    ),
    heartbeatIntervalMs: positiveInt(
      env,
      "KNOWLEDGE_INGEST_HEARTBEAT_MS",
      CONFIG_DEFAULTS.heartbeatIntervalMs
    ),
    jobRetentionDays: positiveInt(
      env,
      "KNOWLEDGE_INGEST_JOB_RETENTION_DAYS",
      CONFIG_DEFAULTS.jobRetentionDays
    ),
    leaseSeconds: positiveInt(
      env,
      "KNOWLEDGE_INGEST_LEASE_SECONDS",
      CONFIG_DEFAULTS.leaseSeconds
    ),
    maxAttempts: positiveInt(
      env,
      "KNOWLEDGE_INGEST_MAX_ATTEMPTS",
      CONFIG_DEFAULTS.maxAttempts
    ),
    pollIntervalMs: positiveInt(
      env,
      "KNOWLEDGE_INGEST_POLL_MS",
      CONFIG_DEFAULTS.pollIntervalMs
    ),
    poolMax: positiveInt(
      env,
      "KNOWLEDGE_INGEST_PG_POOL_MAX",
      CONFIG_DEFAULTS.poolMax
    ),
    port: positiveInt(env, "PORT", CONFIG_DEFAULTS.port),
    retryBaseMs: positiveInt(
      env,
      "KNOWLEDGE_INGEST_RETRY_BASE_MS",
      CONFIG_DEFAULTS.retryBaseMs
    ),
    retryMaxMs: positiveInt(
      env,
      "KNOWLEDGE_INGEST_RETRY_MAX_MS",
      CONFIG_DEFAULTS.retryMaxMs
    ),
    statementTimeoutMs: positiveInt(
      env,
      "KNOWLEDGE_INGEST_STATEMENT_TIMEOUT_MS",
      CONFIG_DEFAULTS.statementTimeoutMs
    ),
  });
  if (Result.isFailure(numbers)) {
    return Result.fail(numbers.failure);
  }
  const values = numbers.success;
  return Result.mapError(
    decodeIngestConfig({
      applySchemaOnBoot:
        env.KNOWLEDGE_INGEST_APPLY_SCHEMA !== "0" &&
        env.KNOWLEDGE_INGEST_APPLY_SCHEMA !== "false",
      databaseUrl: env.KNOWLEDGE_INGEST_DATABASE_URL?.trim() || null,
      pool: {
        max: values.poolMax,
        statementTimeoutMs: values.statementTimeoutMs,
      },
      port: values.port,
      sourceUrlPrefixes: prefixes.success,
      syncIntervalMs: syncIntervalMs.success,
      token: token.success,
      worker: {
        claimBatchSize: values.claimBatchSize,
        heartbeatIntervalMs: values.heartbeatIntervalMs,
        jobRetentionDays: values.jobRetentionDays,
        leaseSeconds: values.leaseSeconds,
        maxAttempts: values.maxAttempts,
        pollIntervalMs: values.pollIntervalMs,
        pruneIntervalMs: CONFIG_DEFAULTS.pruneIntervalMs,
        retryBaseMs: values.retryBaseMs,
        retryMaxMs: values.retryMaxMs,
      },
      workerEnabled:
        env.KNOWLEDGE_INGEST_WORKER !== "0" &&
        env.KNOWLEDGE_INGEST_WORKER !== "false",
    }),
    (issue) => new IngestConfigError({ message: issue.message, variable: null })
  );
};

// The typed loader the Effect entrypoint uses; a bad environment is a value
// the caller can fail on rather than an exception from a constructor.
export const ingestConfigFromEnv = (
  env: Record<string, string | undefined>
): Effect.Effect<IngestConfig, IngestConfigError> =>
  Effect.suspend(() => Effect.fromResult(buildIngestConfig(env)));

// Synchronous adapter for callers outside the Effect runtime.
export const configFromEnv = (
  env: Record<string, string | undefined>
): IngestConfig => {
  const result = buildIngestConfig(env);
  if (Result.isFailure(result)) {
    throw new Error(result.failure.message);
  }
  return result.success;
};

/** Production defaults with a caller-supplied token; used by tests. */
export const baseConfig = (
  token: string,
  overrides: Partial<IngestConfig> = {}
): IngestConfig => ({
  applySchemaOnBoot: CONFIG_DEFAULTS.applySchemaOnBoot,
  databaseUrl: null,
  pool: {
    max: CONFIG_DEFAULTS.poolMax,
    statementTimeoutMs: CONFIG_DEFAULTS.statementTimeoutMs,
  },
  port: CONFIG_DEFAULTS.port,
  sourceUrlPrefixes: [...DEFAULT_SOURCE_URL_PREFIXES],
  syncIntervalMs: CONFIG_DEFAULTS.syncIntervalMs,
  token,
  worker: {
    claimBatchSize: CONFIG_DEFAULTS.claimBatchSize,
    heartbeatIntervalMs: CONFIG_DEFAULTS.heartbeatIntervalMs,
    jobRetentionDays: CONFIG_DEFAULTS.jobRetentionDays,
    leaseSeconds: CONFIG_DEFAULTS.leaseSeconds,
    maxAttempts: CONFIG_DEFAULTS.maxAttempts,
    pollIntervalMs: CONFIG_DEFAULTS.pollIntervalMs,
    pruneIntervalMs: CONFIG_DEFAULTS.pruneIntervalMs,
    retryBaseMs: CONFIG_DEFAULTS.retryBaseMs,
    retryMaxMs: CONFIG_DEFAULTS.retryMaxMs,
  },
  workerEnabled: CONFIG_DEFAULTS.workerEnabled,
  ...overrides,
});
