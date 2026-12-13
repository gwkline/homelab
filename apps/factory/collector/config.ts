// Collector configuration, read entirely from CronJob env (see README).
import { createHash } from "node:crypto";

import { Config, ConfigProvider, Effect, Schema, SchemaGetter } from "effect";

// The collector loop still asks for settings synchronously, so this is the
// shape it sees. 78 is EX_CONFIG: the deployment supplied a setting the
// collector cannot run with.
export class ConfigError extends Error {
  readonly exitCode = 78;
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

// The Effect callers (and FA-05's loop) get the same failure without a throw;
// both members are Effect's own tagged config and schema errors.
export type CollectorConfigError = Config.ConfigError | Schema.SchemaError;

// Every factory lifecycle label. An issue carrying any of these already maps
// to a logical Run. The shell components read the same set from
// apps/factory/lib/labels.json, and the collector test compares the two, so a
// label added to only one side fails CI.
const FactoryLifecycleLabels = Schema.Literals([
  "factory/queued",
  "factory/in-progress",
  "factory/draft-pr",
  "factory/needs-review",
  "factory/failed",
  "factory/cancelled",
  "factory/stuck",
]);

export const FACTORY_LIFECYCLE_LABELS: readonly (typeof FactoryLifecycleLabels.Type)[] =
  FactoryLifecycleLabels.literals;

const DEFAULT_API_BASE = "https://api.github.com";
const DEFAULT_PROFILE = "code-pr";
const DEFAULT_RULE_VERSION = "v1";
const DEFAULT_QUEUED_LABEL = "factory/queued";
const DEFAULT_MAX_PAGES = 10;
const DEFAULT_MAX_RETRIES = 4;

const REPO_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const PROFILE_SHAPE = /^[a-z0-9][a-z0-9-]*$/u;
const RULE_VERSION_SHAPE = /^[a-z0-9][a-z0-9.-]*$/u;
const LABEL_SHAPE = /^[\w/-]+$/u;

// Option-like settings treat a blank value as absent, matching the environment
// the CronJob has always been given (Kubernetes renders an unset variable as
// absent, an explicitly empty one as ""). Config supplies its documented
// defaults only for a missing variable, so a present blank profile, version or
// label still reaches the schema and is rejected instead of silently
// defaulted.
const optionalTrimmed = Schema.String.pipe(
  Schema.decodeTo(Schema.NullOr(Schema.NonEmptyString), {
    decode: SchemaGetter.transform((raw) => {
      const value = raw.trim();
      return value.length === 0 ? null : value;
    }),
    encode: SchemaGetter.transform((value) => value ?? ""),
  })
);

const isoTimestamp = Schema.String.check(
  Schema.makeFilter((raw: string) => !Number.isNaN(new Date(raw).getTime()), {
    expected: "an ISO-8601 timestamp",
  })
).pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform((raw) => new Date(raw).toISOString()),
    encode: SchemaGetter.transform((value) => value),
  })
);

const optionalSince = Schema.String.pipe(
  Schema.decodeTo(Schema.NullOr(isoTimestamp), {
    decode: SchemaGetter.transform((raw) => {
      const value = raw.trim();
      return value.length === 0 ? null : value;
    }),
    encode: SchemaGetter.transform((value) => value ?? ""),
  })
);

const dryRun = Schema.String.pipe(
  Schema.decodeTo(Schema.Boolean, {
    decode: SchemaGetter.transform((raw) => raw.trim() === "true"),
    encode: SchemaGetter.transform((value) => (value ? "true" : "false")),
  })
);

// A count below one is impossible, not a small value to clamp. A blank string
// takes the documented default because older CronJobs carried the variable
// with no value rather than omitting it.
const positiveInt = (fallback: number) =>
  Schema.String.pipe(
    Schema.decodeTo(Schema.Int.check(Schema.isGreaterThan(0)), {
      decode: SchemaGetter.transform((raw) => {
        const value = raw.trim();
        return value.length === 0 ? fallback : Number(value);
      }),
      encode: SchemaGetter.transform(String),
    })
  );

const repository = Schema.String.check(Schema.isPattern(REPO_SHAPE));

const repositoryList = Schema.String.pipe(
  Schema.decodeTo(Schema.Array(repository), {
    decode: SchemaGetter.transform((raw) => [
      ...new Set(
        raw
          .split(",")
          .map((repo) => repo.trim())
          .filter((repo) => repo.length > 0)
      ),
    ]),
    encode: SchemaGetter.transform((repos) => repos.join(",")),
  }),
  Schema.check(Schema.isMinLength(1))
);

// The decoded settings, one schema for the env-shaped strings Config reads and
// the typed values the collector uses. Validation belongs here, once, so a
// bad deployment fails before the first poll instead of turning into a
// surprising value inside the loop.
export const CollectorConfigSchema = Schema.Struct({
  apiBase: Schema.Trim,
  defaultProfile: Schema.Trim.check(Schema.isPattern(PROFILE_SHAPE)),
  dryRun,
  eligibilityLabel: optionalTrimmed,
  maxPages: positiveInt(DEFAULT_MAX_PAGES),
  maxRetries: positiveInt(DEFAULT_MAX_RETRIES),
  queuedLabel: Schema.Trim.check(Schema.isPattern(LABEL_SHAPE)),
  repos: repositoryList,
  ruleVersion: Schema.Trim.check(Schema.isPattern(RULE_VERSION_SHAPE)),
  since: optionalSince,
});
export type CollectorConfig = typeof CollectorConfigSchema.Type;

// Config reads the raw strings and applies only the documented defaults; the
// schema above decides whether what is present is meaningful. Empty strings
// are preserved by the provider so a blank variable can be told from an
// unset one.
const rawCollectorConfig = Config.all({
  apiBase: Config.String("GITHUB_API_BASE").pipe(
    Config.withDefault(DEFAULT_API_BASE)
  ),
  defaultProfile: Config.String("FACTORY_DEFAULT_PROFILE").pipe(
    Config.withDefault(DEFAULT_PROFILE)
  ),
  dryRun: Config.String("FACTORY_COLLECTOR_DRY_RUN").pipe(
    Config.withDefault("")
  ),
  eligibilityLabel: Config.String("FACTORY_ELIGIBILITY_LABEL").pipe(
    Config.withDefault("")
  ),
  maxPages: Config.String("FACTORY_MAX_PAGES").pipe(Config.withDefault("")),
  maxRetries: Config.String("FACTORY_MAX_RETRIES").pipe(Config.withDefault("")),
  queuedLabel: Config.String("FACTORY_QUEUED_LABEL").pipe(
    Config.withDefault(DEFAULT_QUEUED_LABEL)
  ),
  repos: Config.String("FACTORY_REPOS").pipe(Config.withDefault("")),
  ruleVersion: Config.String("FACTORY_RULE_VERSION").pipe(
    Config.withDefault(DEFAULT_RULE_VERSION)
  ),
  since: Config.String("FACTORY_SINCE").pipe(Config.withDefault("")),
});

const decodeCollectorConfig = Schema.decodeUnknownEffect(CollectorConfigSchema);

// The Effect entry point: read the supplied environment, then decode it. A
// missing required variable and a malformed value both fail in the typed
// channel, because the collector cannot start either way.
export const configFromEnv = (
  env: Record<string, string | undefined>
): Effect.Effect<CollectorConfig, CollectorConfigError> =>
  rawCollectorConfig.pipe(
    Effect.flatMap(decodeCollectorConfig),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnvRecord(env, { preserveEmptyStrings: true })
    )
  );

const toLegacyConfigError = (error: CollectorConfigError): ConfigError => {
  const message = error.message.includes('at ["repos"]')
    ? `FACTORY_REPOS is required: ${error.message}`
    : error.message;
  return new ConfigError(message);
};

// The synchronous adapter the loop still calls; FA-05 moves that caller onto
// configFromEnv. This is the one place a config failure leaves the typed
// channel, so it keeps the exit code the CronJob and its tests expect.
export const loadConfig = (env: NodeJS.ProcessEnv): CollectorConfig =>
  Effect.runSync(configFromEnv(env).pipe(Effect.mapError(toLegacyConfigError)));

// One repository/issue/rule version maps to exactly one logical Run. The key
// is logged for audit; the durable ledger is the GitHub label set.
export const runIdempotencyKey = (
  repo: string,
  issueNumber: number,
  profile: string,
  ruleVersion: string
): string => {
  const identity = `github:${repo}:${issueNumber}:${profile}@${ruleVersion}`;
  return createHash("sha256").update(identity).digest("hex");
};
