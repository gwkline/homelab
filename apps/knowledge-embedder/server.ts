/**
 * Entry point: serves the OpenAI-compatible /embeddings surface for the
 * knowledge services while loading the local bge-small model.
 */

import { createServer } from "node:http";

import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import {
  Cause,
  Clock,
  Config,
  ConfigProvider,
  Context,
  Effect,
  Exit,
  Layer,
  Runtime,
} from "effect";
import { HttpRouter } from "effect/http";

import { embedderRoutes } from "./src/app.ts";
import { EmbedderConfig, EmbedderConfigLive } from "./src/config.ts";
import { Embedder, EmbedderLive, EmbedError } from "./src/embed.ts";
import { createJsonLogger } from "./src/log.ts";

const logger = createJsonLogger();

// Kubernetes sends SIGKILL 30s after SIGTERM.
const SHUTDOWN_DEADLINE_MS = 25_000;

let deadline: NodeJS.Timeout | undefined;
const startShutdownDeadline = (signal: NodeJS.Signals): void => {
  if (deadline !== undefined) {
    return;
  }
  logger.info("shutdown", { signal });
  deadline = setTimeout(() => process.exit(1), SHUTDOWN_DEADLINE_MS).unref();
};
// Start the hard deadline before NodeRuntime interrupts the server layer.
process.on("SIGTERM", startShutdownDeadline);
process.on("SIGINT", startShutdownDeadline);

const server = Layer.unwrap(
  EmbedderConfig.pipe(
    Effect.map(({ model, port }) =>
      HttpRouter.serve(embedderRoutes(logger), {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(
        Layer.provide(
          NodeHttpServer.layer(createServer, {
            gracefulShutdownTimeout: SHUTDOWN_DEADLINE_MS,
            port,
          })
        ),
        Layer.tap(() =>
          Effect.sync(() => logger.info("listening", { model, port }))
        )
      )
    )
  )
).pipe(
  Layer.provideMerge(EmbedderLive),
  Layer.provideMerge(EmbedderConfigLive),
  Layer.provide(
    ConfigProvider.layer(ConfigProvider.fromEnv({ preserveEmptyStrings: true }))
  )
);

const program = Effect.scoped(
  Effect.gen(function* runServer() {
    const startedAt = yield* Clock.currentTimeMillis;
    const services = yield* Layer.build(server);
    const { modelDir, threads } = Context.get(services, EmbedderConfig);
    // Fail the pod on a model load error rather than serving 503s forever.
    yield* Context.get(services, Embedder).awaitReady.pipe(
      Effect.tapError((error) =>
        Effect.sync(() =>
          logger.error("model load failed", {
            dir: modelDir,
            reason: error.message,
          })
        )
      )
    );
    const readyAt = yield* Clock.currentTimeMillis;
    logger.info("model loaded", {
      dir: modelDir,
      ms: readyAt - startedAt,
      threads,
    });
    return yield* Effect.never;
  })
);

NodeRuntime.runMain(program, {
  disableErrorReporting: true,
  teardown: (exit, onExit) => {
    process.off("SIGTERM", startShutdownDeadline);
    process.off("SIGINT", startShutdownDeadline);
    if (deadline !== undefined) {
      clearTimeout(deadline);
    }
    if (Exit.isFailure(exit)) {
      if (deadline !== undefined && Cause.hasInterruptsOnly(exit.cause)) {
        onExit(0);
        return;
      }
      const error = Cause.squash(exit.cause);
      if (error instanceof Config.ConfigError) {
        logger.error("invalid configuration", { reason: error.message });
      } else if (!(error instanceof EmbedError)) {
        logger.error(
          deadline === undefined ? "server failed" : "shutdown failed",
          {
            reason: error instanceof Error ? error.message : String(error),
          }
        );
      }
    }
    Runtime.defaultTeardown(exit, onExit);
  },
});
