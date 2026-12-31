import { NodeRuntime } from "@effect/platform-node";
import { Console, Data, Effect, Exit, Runtime, Schema } from "effect";

import {
  prepareReview,
  prepareSyntheticReview,
  scoreReview,
} from "./ab-eval.ts";
import {
  loadConfig,
  loadKnowledgeConfig,
  loadSyntheticConfig,
} from "./config.ts";
import type { AppConfig } from "./config.ts";
import { ingestCorpus, readCorpus } from "./ingest.ts";
import { KnowledgeClient, KnowledgeClientLive } from "./knowledge-client.ts";
import type { KnowledgeOperations } from "./knowledge-client.ts";
import { createChatClient } from "./llm-client.ts";
import { createRewriter } from "./rewrite.ts";
import { createRewriteServer } from "./server.ts";

class CommandError extends Data.TaggedError("CommandError")<{
  readonly stage:
    | "arguments"
    | "configuration"
    | "corpus"
    | "review"
    | "output"
    | "listen";
}> {}

const configure = <A>(load: () => A) =>
  Effect.try({
    catch: () => new CommandError({ stage: "configuration" }),
    try: load,
  });

const prepare = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    catch: () => new CommandError({ stage: "review" }),
    try: run,
  });

const jsonOutput = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const formatResult = (value: unknown) =>
  jsonOutput(value).pipe(
    Effect.mapError(() => new CommandError({ stage: "output" }))
  );

const serve = (config: AppConfig, knowledge: KnowledgeOperations) =>
  Effect.scoped(
    Effect.gen(function* serveUntilInterrupted() {
      const chat = createChatClient(config);
      const context = yield* Effect.context();
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          createRewriteServer({
            readToken: config.readToken,
            ready: () =>
              Effect.runPromiseWith(context)(
                Effect.all([knowledge.ready(), Effect.promise(chat.ready)], {
                  concurrency: "unbounded",
                }).pipe(Effect.map((checks) => checks.every(Boolean)))
              ),
            rewrite: createRewriter(config, knowledge, chat),
          })
        ),
        (listener) =>
          Effect.callback((resume) => {
            listener.close(() => resume(Effect.void));
          })
      );
      return yield* Effect.callback<never, CommandError>((resume) => {
        const onError = () =>
          resume(Effect.fail(new CommandError({ stage: "listen" })));
        server.once("error", onError);
        server.listen(config.port);
        return Effect.sync(() => {
          server.off("error", onError);
        });
      });
    })
  );

export const runCommand = Effect.fnUntraced(function* runCommand(
  [command = "serve", first, second, third, ...rest]: readonly string[],
  env: NodeJS.ProcessEnv
) {
  if (command === "ab-score" && first && second && !third) {
    return yield* formatResult(
      yield* prepare(() => scoreReview(first, second))
    );
  }
  if (command === "ab-synthetic" && first && second && !third) {
    const config = yield* configure(() => loadSyntheticConfig(env));
    const count = yield* prepare(() =>
      prepareSyntheticReview(first, second, config)
    );
    return `Prepared ${count} blind pairs`;
  }
  if (command === "ingest" && first && !second) {
    const config = yield* configure(() => loadKnowledgeConfig(env));
    const { forConfig } = yield* KnowledgeClient;
    const records = yield* Effect.tryPromise({
      catch: () => new CommandError({ stage: "corpus" }),
      try: () => readCorpus(first),
    });
    return yield* formatResult(
      yield* ingestCorpus(config, forConfig(config), records)
    );
  }
  if (
    command === "ab-prepare" &&
    first &&
    second &&
    third &&
    rest.length === 0
  ) {
    const config = yield* configure(() => loadConfig(env));
    const { forConfig } = yield* KnowledgeClient;
    const rewrite = createRewriter(
      config,
      forConfig(config),
      createChatClient(config)
    );
    const count = yield* prepare(() =>
      prepareReview(first, second, third, rewrite)
    );
    return `Prepared ${count} blind pairs`;
  }
  if (command === "serve" && !first) {
    const config = yield* configure(() => loadConfig(env));
    const { forConfig } = yield* KnowledgeClient;
    return yield* serve(config, forConfig(config));
  }
  return yield* new CommandError({ stage: "arguments" });
});

const logFailure = (error: unknown) =>
  Console.error(
    error instanceof CommandError && error.stage === "listen"
      ? "Could not listen for rewrite requests"
      : "Command failed; check the arguments, configuration and upstream availability (see README)."
  );

if (import.meta.main) {
  NodeRuntime.runMain(
    runCommand(process.argv.slice(2), process.env).pipe(
      Effect.tap(Console.log),
      Effect.tapError(logFailure),
      Effect.provide(KnowledgeClientLive)
    ),
    {
      disableErrorReporting: true,
      teardown: (exit, onExit) =>
        Exit.hasInterrupts(exit)
          ? onExit(0)
          : Runtime.defaultTeardown(exit, onExit),
    }
  );
}
