import { existsSync, readFileSync } from "node:fs";

import { Config, ConfigProvider, Data, Effect, Schema } from "effect";

import type { RetrievalMode } from "./store.ts";

// The search modes the service can serve. A value outside this set cannot be
// ranked by any channel, so it is a decode issue rather than a fallback.
export const RetrievalModeSchema = Schema.Literals([
  "bm25",
  "vector",
  "hybrid",
]);

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));
const Port = Schema.Int.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(65_535)
);

// The retrieval settings, decoded once from their environment. Values are
// typed here so the app, stores and entrypoint never see a string where a
// duration belongs; a bad value fails as a typed config error at startup.
export const RetrievalConfigSchema = Schema.Struct({
  channelWindowFactor: PositiveInt,
  databaseUrl: Schema.NullOr(Schema.NonEmptyString),
  defaultMode: RetrievalModeSchema,
  defaultNamespace: Schema.NonEmptyString,
  defaultTopK: PositiveInt,
  ingestBaseUrl: Schema.NullOr(Schema.NonEmptyString),
  ingestTimeoutMs: PositiveInt,
  ingestToken: Schema.NullOr(Schema.NonEmptyString),
  logQueries: Schema.Boolean,
  maxQueryLength: PositiveInt,
  maxTopK: PositiveInt,
  poolMax: PositiveInt,
  port: Port,
  requestTimeoutMs: PositiveInt,
  rrfK: PositiveInt,
  searchNamespace: Schema.NullOr(
    Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u))
  ),
  searchToken: Schema.NullOr(Schema.NonEmptyString),
  seedFile: Schema.NullOr(Schema.NonEmptyString),
  token: Schema.NonEmptyString,
}).check(
  Schema.makeFilter((config) => {
    const issues: string[] = [];
    if (config.defaultTopK > config.maxTopK) {
      issues.push(
        `KNOWLEDGE_DEFAULT_TOP_K (${config.defaultTopK}) must not exceed KNOWLEDGE_MAX_TOP_K (${config.maxTopK})`
      );
    }
    if (config.searchToken !== null && config.searchNamespace === null) {
      issues.push(
        "a search token requires KNOWLEDGE_RETRIEVAL_SEARCH_NAMESPACE"
      );
    }
    if (config.searchToken !== null && config.searchToken === config.token) {
      issues.push(
        "the search token must differ from the admin token, or it would carry admin scope"
      );
    }
    return issues;
  })
);
export type RetrievalConfig = typeof RetrievalConfigSchema.Type;

export const CONFIG_DEFAULTS = {
  channelWindowFactor: 2,
  defaultMode: "hybrid" as RetrievalMode,
  defaultNamespace: "default",
  defaultTopK: 5,
  ingestTimeoutMs: 5000,
  logQueries: false,
  maxQueryLength: 2000,
  maxTopK: 50,
  poolMax: 10,
  port: 3000,
  requestTimeoutMs: 5000,
  rrfK: 60,
} as const;

// A config failure is either an unreadable source (a Secret mount that never
// appeared) or a value that is present but wrong; retrying only helps the
// first, so the two stay distinct.
export class RetrievalConfigError extends Data.TaggedError(
  "RetrievalConfigError"
)<{
  readonly kind: "source" | "invalid";
  readonly message: string;
}> {}

const NAMES = {
  databaseUrl: "KNOWLEDGE_RETRIEVAL_DATABASE_URL",
  databaseUrlFallback: "DATABASE_URL",
  defaultMode: "KNOWLEDGE_DEFAULT_MODE",
  defaultNamespace: "KNOWLEDGE_DEFAULT_NAMESPACE",
  defaultTopK: "KNOWLEDGE_DEFAULT_TOP_K",
  ingestBaseUrl: "KNOWLEDGE_INGEST_BASE_URL",
  ingestTimeoutMs: "KNOWLEDGE_INGEST_TIMEOUT_MS",
  ingestToken: "KNOWLEDGE_INGEST_TOKEN",
  ingestTokenFile: "KNOWLEDGE_INGEST_TOKEN_FILE",
  logQueries: "KNOWLEDGE_LOG_QUERIES",
  maxQueryLength: "KNOWLEDGE_MAX_QUERY_LENGTH",
  maxTopK: "KNOWLEDGE_MAX_TOP_K",
  poolMax: "KNOWLEDGE_PG_POOL_MAX",
  port: "PORT",
  requestTimeoutMs: "KNOWLEDGE_TIMEOUT_MS",
  rrfK: "KNOWLEDGE_RRF_K",
  searchNamespace: "KNOWLEDGE_RETRIEVAL_SEARCH_NAMESPACE",
  searchToken: "KNOWLEDGE_RETRIEVAL_SEARCH_TOKEN",
  searchTokenFile: "KNOWLEDGE_RETRIEVAL_SEARCH_TOKEN_FILE",
  seedFile: "KNOWLEDGE_SEED_FILE",
  token: "KNOWLEDGE_RETRIEVAL_TOKEN",
  tokenFile: "KNOWLEDGE_RETRIEVAL_TOKEN_FILE",
} as const;

const text = (name: string) => Config.String(name).pipe(Config.withDefault(""));
const positiveInt = (name: string, fallback: number) =>
  Config.schema(PositiveInt, name).pipe(Config.withDefault(fallback));

const RawConfig = Config.all({
  databaseUrl: text(NAMES.databaseUrl),
  databaseUrlFallback: text(NAMES.databaseUrlFallback),
  defaultMode: Config.schema(RetrievalModeSchema, NAMES.defaultMode).pipe(
    Config.withDefault(CONFIG_DEFAULTS.defaultMode)
  ),
  defaultNamespace: text(NAMES.defaultNamespace),
  defaultTopK: positiveInt(NAMES.defaultTopK, CONFIG_DEFAULTS.defaultTopK),
  ingestBaseUrl: text(NAMES.ingestBaseUrl),
  ingestTimeoutMs: positiveInt(
    NAMES.ingestTimeoutMs,
    CONFIG_DEFAULTS.ingestTimeoutMs
  ),
  ingestToken: text(NAMES.ingestToken),
  ingestTokenFile: text(NAMES.ingestTokenFile),
  logQueries: text(NAMES.logQueries),
  maxQueryLength: positiveInt(
    NAMES.maxQueryLength,
    CONFIG_DEFAULTS.maxQueryLength
  ),
  maxTopK: positiveInt(NAMES.maxTopK, CONFIG_DEFAULTS.maxTopK),
  poolMax: positiveInt(NAMES.poolMax, CONFIG_DEFAULTS.poolMax),
  port: Config.schema(Port, NAMES.port).pipe(
    Config.withDefault(CONFIG_DEFAULTS.port)
  ),
  requestTimeoutMs: positiveInt(
    NAMES.requestTimeoutMs,
    CONFIG_DEFAULTS.requestTimeoutMs
  ),
  rrfK: positiveInt(NAMES.rrfK, CONFIG_DEFAULTS.rrfK),
  searchNamespace: text(NAMES.searchNamespace),
  searchToken: text(NAMES.searchToken),
  searchTokenFile: text(NAMES.searchTokenFile),
  seedFile: text(NAMES.seedFile),
  token: text(NAMES.token),
  tokenFile: text(NAMES.tokenFile),
});

type RawRetrievalConfig = Config.Success<typeof RawConfig>;

// A provider failure is a source problem (the Secret mount or file could not
// be read); a decoder failure is an invalid value. The startup report tells
// the operator which one it is.
const fromConfigError = (error: Config.ConfigError): RetrievalConfigError =>
  new RetrievalConfigError({
    kind: error.cause._tag === "SourceError" ? "source" : "invalid",
    message: error.message,
  });

const readSecret = (
  path: string,
  envName: string
): Effect.Effect<string, RetrievalConfigError> =>
  Effect.try({
    catch: (cause) =>
      new RetrievalConfigError({
        kind: "source",
        message: `${envName} ${path} unreadable: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      }),
    try: () => readFileSync(path, "utf-8").trim(),
  });

// Fail closed: the service never starts without a secret-backed admin token.
const adminToken = (
  raw: RawRetrievalConfig
): Effect.Effect<string, RetrievalConfigError> => {
  const direct = raw.token.trim();
  if (direct !== "") {
    return Effect.succeed(direct);
  }
  const file = raw.tokenFile.trim();
  if (file !== "") {
    return readSecret(file, NAMES.tokenFile);
  }
  return Effect.fail(
    new RetrievalConfigError({
      kind: "invalid",
      message:
        "no auth token configured: set KNOWLEDGE_RETRIEVAL_TOKEN or KNOWLEDGE_RETRIEVAL_TOKEN_FILE (secret-backed, required)",
    })
  );
};

// The search token secret is mounted optional, so a missing file means the
// token is not provisioned yet and only the admin token works.
const searchToken = (
  raw: RawRetrievalConfig
): Effect.Effect<string | null, RetrievalConfigError> => {
  const direct = raw.searchToken.trim();
  if (direct !== "") {
    return Effect.succeed(direct);
  }
  const file = raw.searchTokenFile.trim();
  if (file === "" || !existsSync(file)) {
    return Effect.succeed(null);
  }
  return readSecret(file, NAMES.searchTokenFile).pipe(
    Effect.map((value) => (value === "" ? null : value))
  );
};

const ingestToken = (
  raw: RawRetrievalConfig,
  token: string
): Effect.Effect<string, RetrievalConfigError> => {
  const direct = raw.ingestToken.trim();
  if (direct !== "") {
    return Effect.succeed(direct);
  }
  const file = raw.ingestTokenFile.trim();
  if (file !== "") {
    return readSecret(file, NAMES.ingestTokenFile);
  }
  return Effect.succeed(token);
};

const trimOrNull = (value: string): string | null =>
  value.trim() === "" ? null : value.trim();

const assemble = (
  raw: RawRetrievalConfig
): Effect.Effect<RetrievalConfig, RetrievalConfigError> =>
  Effect.gen(function* assembleConfig() {
    const token = yield* adminToken(raw);
    const candidate = {
      channelWindowFactor: CONFIG_DEFAULTS.channelWindowFactor,
      databaseUrl:
        trimOrNull(raw.databaseUrl) ?? trimOrNull(raw.databaseUrlFallback),
      defaultMode: raw.defaultMode,
      defaultNamespace:
        raw.defaultNamespace.trim() || CONFIG_DEFAULTS.defaultNamespace,
      defaultTopK: raw.defaultTopK,
      ingestBaseUrl: trimOrNull(raw.ingestBaseUrl),
      ingestTimeoutMs: raw.ingestTimeoutMs,
      ingestToken: yield* ingestToken(raw, token),
      logQueries: raw.logQueries === "1" || raw.logQueries === "true",
      maxQueryLength: raw.maxQueryLength,
      maxTopK: raw.maxTopK,
      poolMax: raw.poolMax,
      port: raw.port,
      requestTimeoutMs: raw.requestTimeoutMs,
      rrfK: raw.rrfK,
      searchNamespace: trimOrNull(raw.searchNamespace),
      searchToken: yield* searchToken(raw),
      seedFile: trimOrNull(raw.seedFile),
      token,
    };
    return yield* Schema.decodeUnknownEffect(RetrievalConfigSchema)(
      candidate
    ).pipe(
      Effect.mapError(
        (issue) =>
          new RetrievalConfigError({ kind: "invalid", message: issue.message })
      )
    );
  });

// The ambient provider is the process environment. Exported as an effect so a
// layer can be built from it without reading process.env anywhere.
export const retrievalConfig: Effect.Effect<
  RetrievalConfig,
  RetrievalConfigError
> = RawConfig.pipe(Effect.mapError(fromConfigError), Effect.flatMap(assemble));

// The current entrypoint and its tests still load config synchronously. This
// adapter runs the same Effect and lets its typed error surface as the thrown
// value, so the legacy edge cannot drift from the Schema path.
export const configFromEnv = (
  env: Record<string, string | undefined>
): RetrievalConfig =>
  Effect.runSync(
    RawConfig.pipe(
      Effect.mapError(fromConfigError),
      Effect.flatMap(assemble),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnvRecord(env)
      )
    )
  );

/** Production defaults with a caller-supplied token; used by tests. */
export const baseConfig = (
  token: string,
  overrides: Partial<RetrievalConfig> = {}
): RetrievalConfig => ({
  channelWindowFactor: CONFIG_DEFAULTS.channelWindowFactor,
  databaseUrl: null,
  defaultMode: CONFIG_DEFAULTS.defaultMode,
  defaultNamespace: CONFIG_DEFAULTS.defaultNamespace,
  defaultTopK: CONFIG_DEFAULTS.defaultTopK,
  ingestBaseUrl: null,
  ingestTimeoutMs: CONFIG_DEFAULTS.ingestTimeoutMs,
  ingestToken: null,
  logQueries: CONFIG_DEFAULTS.logQueries,
  maxQueryLength: CONFIG_DEFAULTS.maxQueryLength,
  maxTopK: CONFIG_DEFAULTS.maxTopK,
  poolMax: CONFIG_DEFAULTS.poolMax,
  port: CONFIG_DEFAULTS.port,
  requestTimeoutMs: CONFIG_DEFAULTS.requestTimeoutMs,
  rrfK: CONFIG_DEFAULTS.rrfK,
  searchNamespace: null,
  searchToken: null,
  seedFile: null,
  token,
  ...overrides,
});
