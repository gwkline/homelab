import { Data, Deferred, Effect, ManagedRuntime } from "effect";
import { isSqlError } from "effect/sql/SqlError";

import {
  KNOWLEDGE_SCHEMA_VERSION,
  migrateKnowledgeSchema,
} from "../src/schema/index.ts";
import { createJsonLogger } from "../src/shared/log.ts";
import { SHUTDOWN_DEADLINE_MS, startHttpServer } from "./http-server.ts";
import { ingestRoutes } from "./ingest/app.ts";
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
import { startSourceScheduler } from "./ingest/scheduler.ts";
import { startWorker } from "./ingest/worker.ts";
import { sqlLayer, sqlQuery } from "./postgres.ts";

const logger = createJsonLogger();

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
    sql === null
      ? createMemoryIngestStore({ maxAttempts: config.worker.maxAttempts })
      : new PgIngestStore(sqlQuery(sql), {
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
  const scheduler = config.workerEnabled
    ? startSourceScheduler({
        intervalMs: config.syncIntervalMs,
        logger,
        store,
      })
    : null;

  const closeServer = yield* startHttpServer(
    ingestRoutes({ config, logger, store }),
    config.port
  ).pipe(Effect.mapError((cause) => startupError(messageOf(cause))));
  logger.info("listening", {
    backend: store.backend,
    port: config.port,
    worker: worker === null ? "disabled" : worker.workerId,
  });

  const signal = yield* Deferred.make<string>();
  const stopOn = (name: string) => (): void => {
    Effect.runSync(Deferred.succeed(signal, name));
  };
  process.once("SIGTERM", stopOn("SIGTERM"));
  process.once("SIGINT", stopOn("SIGINT"));

  const received = yield* Deferred.await(signal);
  logger.info("shutdown", { signal: received });
  // A job still running at the deadline is abandoned; its lease expires and
  // another worker retries it.
  const deadline = setTimeout(() => process.exit(1), SHUTDOWN_DEADLINE_MS);
  deadline.unref();

  yield* Effect.tryPromise({
    catch: (cause) => startupError(messageOf(cause), received),
    try: async () => {
      scheduler?.stop();
      await Promise.all([Effect.runPromise(closeServer), worker?.stop()]);
      await sql?.dispose();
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
