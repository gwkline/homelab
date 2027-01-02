import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Cause, Config, Console, Effect, Layer, Option } from "effect";
import { FetchHttpClient } from "effect/http";

import { ClassifierLive, SerialClassifierLive } from "./classifier.ts";
import { pipelineFailure, TriageError } from "./domain.ts";
import { ExecutorMessagesLive } from "./gmail/executor-messages.ts";
import { ExecutorGmail } from "./gmail/executor.ts";
import { OAuthGmail } from "./gmail/oauth.ts";
import { DEFAULT_CAP } from "./guard.ts";
import { StdoutSinkLive } from "./log.ts";
import { runMessageWorker } from "./message-worker.ts";
import { runTriage } from "./pipeline.ts";
import type { TriageMode } from "./pipeline.ts";

const resolveTriageMode = (
  envMode: string | undefined,
  argv: readonly string[]
): TriageMode | null => {
  if (
    envMode !== undefined &&
    envMode !== "dry-run" &&
    envMode !== "write" &&
    envMode !== "evaluation"
  ) {
    return null;
  }
  return argv.includes("--dry-run") ? "dry-run" : (envMode ?? null);
};

export const messageMode = (
  envMode: string | undefined,
  argv: readonly string[],
  writes: string | null
) => {
  const dryRun = argv.includes("--dry-run");
  return (
    (envMode === "dry-run" && dryRun && writes === null) ||
    (envMode === "write" && !dryRun && writes === "yes")
  );
};

const program = Effect.fnUntraced(function* main(
  mode: TriageMode,
  envMode: string | undefined,
  argv: readonly string[]
) {
  const transport = yield* Config.String("GMAIL_TRANSPORT").pipe(
    Config.withDefault("executor")
  );
  const rawMessages = transport === "executor-messages";
  if (transport !== "executor" && transport !== "oauth" && !rawMessages) {
    return yield* pipelineFailure("unsupported Gmail transport");
  }
  const gmail = transport === "oauth" ? OAuthGmail : ExecutorGmail;
  const stateDir = yield* Config.String("TRIAGE_STATE_DIR").pipe(
    Config.withDefault("/var/lib/triage")
  );
  const healthDir = yield* Config.String("TRIAGE_HEALTH_DIR").pipe(
    Config.withDefault("")
  );
  const options = {
    cap: yield* Config.Number("CAP").pipe(
      Config.withDefault(rawMessages ? 1 : DEFAULT_CAP)
    ),
    healthDir: healthDir || stateDir,
    maxPerRun: yield* Config.Number("MAX_PER_RUN").pipe(
      Config.withDefault(rawMessages ? 16 : 40)
    ),
    mode,
    stateDir,
  };
  const classifier = (rawMessages ? SerialClassifierLive : ClassifierLive).pipe(
    Layer.provide(StdoutSinkLive)
  );
  const infrastructure = Layer.mergeAll(
    FetchHttpClient.layer,
    Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" }),
    NodeServices.layer
  );
  if (rawMessages) {
    const writes = yield* Config.option(
      Config.String("TRIAGE_PERSONAL_WRITES")
    );
    if (!messageMode(envMode, argv, Option.getOrNull(writes))) {
      return yield* pipelineFailure("executor-messages mode not approved");
    }
    return yield* runMessageWorker(options).pipe(
      Effect.provide(
        Layer.mergeAll(ExecutorMessagesLive, classifier).pipe(
          Layer.provide(infrastructure)
        )
      )
    );
  }
  return yield* runTriage(options).pipe(
    Effect.provide(
      Layer.mergeAll(gmail, classifier).pipe(Layer.provide(infrastructure))
    )
  );
});

const failureClass = (error: unknown) => {
  if (error instanceof TriageError) {
    if (error.kind === "gmail") {
      return error.declined === true ? "write_declined" : "gmail_error";
    }
    return "pipeline_error";
  }
  return error instanceof Config.ConfigError
    ? "config_error"
    : "unexpected_error";
};

export const runTriageEntry = (
  argv: readonly string[],
  run?: (mode: TriageMode) => Effect.Effect<number, unknown>
) =>
  Effect.gen(function* entry() {
    const envMode = yield* Config.option(Config.String("TRIAGE_MODE"));
    const mode = resolveTriageMode(Option.getOrUndefined(envMode), argv);
    if (mode === null) {
      yield* Console.error("TRIAGE FAILED: invalid_or_missing_mode");
      return 1;
    }
    return yield* run
      ? run(mode)
      : program(mode, Option.getOrUndefined(envMode), argv);
  }).pipe(
    Effect.matchCauseEffect({
      onFailure: (cause) =>
        Console.error(
          `TRIAGE FAILED: ${failureClass(Option.getOrUndefined(Cause.findErrorOption(cause)))}`
        ).pipe(Effect.as(1)),
      onSuccess: Effect.succeed,
    }),
    Effect.tap((code) =>
      code === 0 ? Effect.void : Console.error(`TRIAGE FAILED: exit ${code}`)
    )
  );

if (import.meta.main) {
  NodeRuntime.runMain(
    runTriageEntry(process.argv.slice(2)).pipe(
      Effect.tap((code) =>
        Effect.sync(() => {
          process.exitCode = code;
        })
      )
    ),
    { disableErrorReporting: true }
  );
}
