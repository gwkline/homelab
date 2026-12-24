import { once } from "node:events";

import { serve } from "@hono/node-server";
import { Data, Deferred, Effect } from "effect";

import {
  KNOWLEDGE_SCHEMA_VERSION,
  migrateKnowledgeSchema,
} from "../src/schema.ts";
import { createJsonLogger } from "../src/shared/log.ts";
import { createPgPool } from "../src/shared/pg-pool.ts";
import { createApp } from "./ingest/app.ts";
import { ingestConfigFromEnv } from "./ingest/config.ts";
import { createMemoryManifestStore } from "./ingest/git-sync.ts";
import { PgKnowledgeSink } from "./ingest/knowledge-sink.ts";
import { createMemoryIngestStore } from "./ingest/memory-store.ts";
import { PgIngestStore } from "./ingest/pg-store.ts";
import {
  createMemoryPipelineSink,
  createPipelineHandler,
  pipelineConfigFromEnv,
} from "./ingest/pipeline-worker.ts";
import { startWorker } from "./ingest/worker.ts";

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

  // One sink serves the worker and the git manifest store; the in-memory
  // pair keeps DB-less dev working without an assertion over the two.
  const pgSink =
    pool === null
      ? null
      : new PgKnowledgeSink(pool, {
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
    if (pool === null) {
      logger.warn(
        "no database configured; running the in-memory queue and sink (jobs are NOT durable)",
        {}
      );
    } else {
      const applied = yield* Effect.tryPromise({
        catch: (cause) => startupError(messageOf(cause)),
        try: () => migrateKnowledgeSchema(pool),
      });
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
