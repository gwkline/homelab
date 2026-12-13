import { Config, ConfigProvider, Duration, Effect, Schema } from "effect";

import { postgresError } from "./errors.ts";
import type { PostgresError } from "./errors.ts";

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));
const NonNegativeInt = Schema.Natural;

// The connection settings this layer needs. Values are decoded once at the
// edge so the pool below never sees a string where a duration belongs and a
// bad pool size fails as a typed config error instead of a driver surprise.
export const PgConfig = Schema.Struct({
  acquireTimeout: Schema.Duration,
  applicationName: Schema.NonEmptyString,
  connectTimeout: Schema.Duration,
  idleTimeout: Schema.Duration,
  maxConnections: PositiveInt,
  minConnections: NonNegativeInt,
  multiplex: Schema.Boolean,
  ssl: Schema.Boolean,
  statementTimeout: Schema.Duration,
  url: Schema.Redacted(Schema.NonEmptyString),
}).check(
  Schema.makeFilter((config) => {
    const issues: string[] = [];
    if (config.minConnections > config.maxConnections) {
      issues.push("minConnections must not exceed maxConnections");
    }
    if (!Duration.isFinite(config.connectTimeout)) {
      issues.push("connectTimeout must be finite");
    }
    if (!Duration.isFinite(config.acquireTimeout)) {
      issues.push("acquireTimeout must be finite");
    }
    if (!Duration.isFinite(config.statementTimeout)) {
      issues.push("statementTimeout must be finite");
    }
    return issues;
  })
);
export type PgConfig = typeof PgConfig.Type;

// Defaults are the pool numbers the knowledge services ran with: a small
// pool, a short connect deadline, and a statement deadline that outlives a
// slow query but not a wedged one.
export const DEFAULT_PG_CONFIG = {
  acquireTimeout: Duration.seconds(5),
  applicationName: "homelab-console",
  connectTimeout: Duration.seconds(5),
  idleTimeout: Duration.seconds(60),
  maxConnections: 10,
  minConnections: 0,
  multiplex: false,
  ssl: false,
  statementTimeout: Duration.seconds(30),
} as const;

const RawConfig = Config.all({
  acquireTimeout: Config.Duration("PG_ACQUIRE_TIMEOUT").pipe(
    Config.withDefault(DEFAULT_PG_CONFIG.acquireTimeout)
  ),
  applicationName: Config.String("PG_APPLICATION_NAME").pipe(
    Config.withDefault(DEFAULT_PG_CONFIG.applicationName)
  ),
  connectTimeout: Config.Duration("PG_CONNECT_TIMEOUT").pipe(
    Config.withDefault(DEFAULT_PG_CONFIG.connectTimeout)
  ),
  idleTimeout: Config.Duration("PG_IDLE_TIMEOUT").pipe(
    Config.withDefault(DEFAULT_PG_CONFIG.idleTimeout)
  ),
  maxConnections: Config.Int("PG_POOL_MAX").pipe(
    Config.withDefault(DEFAULT_PG_CONFIG.maxConnections)
  ),
  minConnections: Config.Int("PG_POOL_MIN").pipe(
    Config.withDefault(DEFAULT_PG_CONFIG.minConnections)
  ),
  multiplex: Config.Boolean("PG_MULTIPLEX").pipe(
    Config.withDefault(DEFAULT_PG_CONFIG.multiplex)
  ),
  ssl: Config.Boolean("PG_SSL").pipe(Config.withDefault(DEFAULT_PG_CONFIG.ssl)),
  statementTimeout: Config.Duration("PG_STATEMENT_TIMEOUT").pipe(
    Config.withDefault(DEFAULT_PG_CONFIG.statementTimeout)
  ),
  url: Config.Redacted("DATABASE_URL"),
});

const decodeConfig = Schema.decodeUnknownEffect(PgConfig);

export const validateConfig = (
  input: unknown
): Effect.Effect<PgConfig, PostgresError> =>
  decodeConfig(input).pipe(
    Effect.mapError((issue) => postgresError("config", issue.message))
  );

// Missing database URL and malformed numbers are the same kind: the service
// cannot be built from its environment.
export const configFromEnv = (
  env: Record<string, string | undefined>
): Effect.Effect<PgConfig, PostgresError> =>
  RawConfig.pipe(
    Effect.mapError((error) => postgresError("config", error.message)),
    Effect.flatMap(validateConfig),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnvRecord(env)
    )
  );

// The ambient provider is the process environment. Exported as an effect so
// a layer can be built from it without reading process.env anywhere.
export const pgConfig: Effect.Effect<PgConfig, PostgresError> = RawConfig.pipe(
  Effect.mapError((error) => postgresError("config", error.message)),
  Effect.flatMap(validateConfig)
);
