import { once } from "node:events";

import { serve } from "@hono/node-server";
import { Data, Deferred, Effect, ManagedRuntime } from "effect";
import { isSqlError } from "effect/sql/SqlError";

import {
  KNOWLEDGE_SCHEMA_VERSION,
  migrateKnowledgeSchema,
} from "../src/schema/index.ts";
import { createJsonLogger } from "../src/shared/log.ts";
import { createPgPool } from "../src/shared/pg-pool.ts";
import { createApp } from "./ingest/app.ts";
import { ingestConfigFromEnv } from "./ingest/config.ts";
import { createMemoryManifestStore } from "./ingest/git-sync.ts";
import {
  PgKnowledgeSink,
  sinkEmbeddingConfigFromEnv,
} from "./ingest/knowledge-sink.ts";
import { createMemoryIngestStore } from "./ingest/memory-store.ts";
import { PgIngestStore } from "./ingest/pg-store.ts";
import {
  createMemoryPipelineSink,
  createPipelineHandler,
  pipelineConfigFromEnv,
} from "./ingest/pipeline-worker.ts";
import { startWorker } from "./ingest/worker.ts";
import { sqlLayer } from "./postgres.ts";

const logger = createJsonLogger();

// Kubernetes sends SIGKILL 30s after SIGTERM. A job still running at the
// deadline is abandoned; its lease expires and another worker retries it.
const SHUTDOWN_DEADLINE_MS = 25_000;

// Startup failures are the entrypoint's own concern: the environment could
// not become a config, or a boundary could not be opened.
class StartupError extends Data.TaggedError("StartupError")<{
  readonly message: string;
  readonly signal: string | null;
}> {}

const startupError = (
  message: string,
  signal: string | null = null
): StartupError => new StartupError({ message, signal });

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// The driver's `SqlError` message is generic; the server's reason is its cause.
const databaseError = (error: unknown) =>
  startupError(messageOf(isSqlError(error) ? error.reason.cause : error));

const program = Effect.gen(function* runIngest() {
  const config = yield* ingestConfigFromEnv(process.env);
  const { databaseUrl } = config;

  const pool =
    databaseUrl === null
      ? null
      : yield* Effect.tryPromise({
          catch: (cause) => startupError(messageOf(cause)),
          try: () =>
            createPgPool({
              applicationName: "knowledge-ingest",
              connectionString: databaseUrl,
              max: config.pool.max,
              onError: (error) => {
                logger.warn("idle postgres connection failed", {
                  reason: error.message,
                });
              },
              statementTimeoutMs: config.pool.statementTimeoutMs,
            }),
        });

  // The sink and migrations run on the Effect SQL client; the queue store
  // above keeps its own `pg` pool.
  const sql =
    databaseUrl === null
      ? null
      : ManagedRuntime.make(
          yield* sqlLayer({
            applicationName: "knowledge-ingest",
            max: config.pool.max,
            statementTimeoutMs: config.pool.statementTimeoutMs,
            url: databaseUrl,
          })
        );
  // A managed runtime keeps a failed layer build, so an unreachable database
  // has to stop the process here for the restart to retry it.
  if (sql !== null) {
    yield* Effect.mapError(sql.contextEffect, databaseError);
  }

  // One sink serves the worker and the git manifest store; the in-memory
  // pair keeps DB-less dev working without an assertion over the two.
  const pgSink =
    sql === null
      ? null
      : new PgKnowledgeSink(sql, {
          config: yield* sinkEmbeddingConfigFromEnv(process.env),
          log: (entry) => logger.info("sink", entry),
        });
  const store =
    pool === null
      ? createMemoryIngestStore({ maxAttempts: config.worker.maxAttempts })
      : new PgIngestStore(pool, {
          defaultMaxAttempts: config.worker.maxAttempts,
        });
  const sink = pgSink ?? createMemoryPipelineSink();
  const manifests = pgSink ?? createMemoryManifestStore();

  if (config.applySchemaOnBoot) {
    if (sql === null) {
      logger.warn(
        "no database configured; running the in-memory queue and sink (jobs are NOT durable)",
        {}
      );
    } else {
      const applied = yield* migrateKnowledgeSchema.pipe(
        Effect.provide(yield* sql.contextEffect),
        Effect.mapError(databaseError)
      );
      logger.info("knowledge schema migrated", {
        applied: applied.join(","),
        version: KNOWLEDGE_SCHEMA_VERSION,
      });
    }
  }

  const worker = config.workerEnabled
    ? startWorker({
        config: config.worker,
        handler: createPipelineHandler({
          config: pipelineConfigFromEnv(process.env),
          logger,
          manifests,
          sink,
          store,
        }),
        logger,
        store,
      })
    : null;

  const app = createApp({ config, logger, store });
  const server = yield* Effect.try({
    catch: (cause) => startupError(messageOf(cause)),
    try: () =>
      serve({ fetch: app.fetch, port: config.port }, (info) => {
        logger.info("listening", {
          backend: store.backend,
          port: info.port,
          worker: worker === null ? "disabled" : worker.workerId,
        });
      }),
  });

  const signal = yield* Deferred.make<string>();
  const stopOn = (name: string) => (): void => {
    Effect.runSync(Deferred.succeed(signal, name));
  };
  process.once("SIGTERM", stopOn("SIGTERM"));
  process.once("SIGINT", stopOn("SIGINT"));

  const received = yield* Deferred.await(signal);
  logger.info("shutdown", { signal: received });
  const deadline = setTimeout(() => process.exit(1), SHUTDOWN_DEADLINE_MS);
  deadline.unref();

  yield* Effect.tryPromise({
    catch: (cause) => startupError(messageOf(cause), received),
    try: async () => {
      server.close();
      await Promise.all([worker?.stop(), once(server, "close")]);
      await pool?.end();
      await sql?.dispose();
      await app.dispose();
    },
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        logger.error("shutdown failed", { reason: error.message });
        process.exit(1);
      })
    )
  );

  clearTimeout(deadline);
  yield* Effect.sync(() => process.exit(0));
});

void Effect.runPromise(
  program.pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        Effect.sync(() => {
          logger.error("startup failed", { reason: error.message });
          process.exit(1);
        }),
      onSuccess: () => Effect.void,
    }),
    Effect.catchDefect((defect) =>
      Effect.sync(() => {
        logger.error("startup failed", { reason: messageOf(defect) });
        process.exit(1);
      })
    )
  )
);
