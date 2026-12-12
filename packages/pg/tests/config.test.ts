import { it } from "@effect/vitest";
import { configFromEnv, DEFAULT_PG_CONFIG } from "@homelab/pg/config";
import { isPostgresError } from "@homelab/pg/errors";
import { Duration, Effect, Redacted } from "effect";
import { assert } from "vitest";

const env = {
  DATABASE_URL: "postgresql://knowledge:secret@db:5432/knowledge",
  PG_ACQUIRE_TIMEOUT: "4 seconds",
  PG_APPLICATION_NAME: "knowledge-ingest",
  PG_CONNECT_TIMEOUT: "3 seconds",
  PG_IDLE_TIMEOUT: "90 seconds",
  PG_MULTIPLEX: "true",
  PG_POOL_MAX: "7",
  PG_POOL_MIN: "2",
  PG_SSL: "true",
  PG_STATEMENT_TIMEOUT: "12 seconds",
};

it.effect("every documented variable decodes into the typed config", () =>
  Effect.gen(function* () {
    const config = yield* configFromEnv(env);
    assert.strictEqual(config.applicationName, "knowledge-ingest");
    assert.strictEqual(
      Redacted.value(config.url),
      "postgresql://knowledge:secret@db:5432/knowledge"
    );
    assert.strictEqual(config.maxConnections, 7);
    assert.strictEqual(config.minConnections, 2);
    assert.strictEqual(config.connectTimeout.pipe(Duration.toMillis), 3000);
    assert.strictEqual(config.acquireTimeout.pipe(Duration.toMillis), 4000);
    assert.strictEqual(config.idleTimeout.pipe(Duration.toMillis), 90_000);
    assert.strictEqual(config.statementTimeout.pipe(Duration.toMillis), 12_000);
    assert.strictEqual(config.multiplex, true);
    assert.strictEqual(config.ssl, true);
  })
);

it.effect("optional settings fall back to the documented defaults", () =>
  Effect.gen(function* () {
    const config = yield* configFromEnv({
      DATABASE_URL: "postgresql://db/knowledge",
    });
    assert.strictEqual(
      config.applicationName,
      DEFAULT_PG_CONFIG.applicationName
    );
    assert.strictEqual(config.maxConnections, DEFAULT_PG_CONFIG.maxConnections);
    assert.strictEqual(config.minConnections, DEFAULT_PG_CONFIG.minConnections);
    assert.strictEqual(config.multiplex, DEFAULT_PG_CONFIG.multiplex);
    assert.strictEqual(config.ssl, DEFAULT_PG_CONFIG.ssl);
  })
);

it.effect("a missing database URL is a config error, not a thrown one", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(configFromEnv({}));
    assert.isTrue(isPostgresError(error));
    assert.strictEqual(error.kind, "config");
    assert.strictEqual(error.sqlState, null);
  })
);

it.effect("a minimum pool above the maximum is rejected", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      configFromEnv({
        DATABASE_URL: "postgresql://db/knowledge",
        PG_POOL_MAX: "2",
        PG_POOL_MIN: "3",
      })
    );
    assert.strictEqual(error.kind, "config");
    assert.match(error.message, /minConnections/u);
  })
);

it.effect("a non-positive pool size is rejected", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      configFromEnv({
        DATABASE_URL: "postgresql://db/knowledge",
        PG_POOL_MAX: "0",
      })
    );
    assert.strictEqual(error.kind, "config");
  })
);

it.effect("an unparseable boolean is a config error", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      configFromEnv({
        DATABASE_URL: "postgresql://db/knowledge",
        PG_MULTIPLEX: "sometimes",
      })
    );
    assert.strictEqual(error.kind, "config");
  })
);

it.effect("an infinite statement deadline is rejected", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      configFromEnv({
        DATABASE_URL: "postgresql://db/knowledge",
        PG_STATEMENT_TIMEOUT: "Infinity",
      })
    );
    assert.strictEqual(error.kind, "config");
  })
);
