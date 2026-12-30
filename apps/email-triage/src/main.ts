import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Cause, Config, Console, Effect, Layer, Option } from "effect";
import { FetchHttpClient } from "effect/http";

import { ClassifierLive } from "./classifier.ts";
import { pipelineFailure, TriageError } from "./domain.ts";
import { ExecutorGmail } from "./gmail/executor.ts";
import { OAuthGmail } from "./gmail/oauth.ts";
import { DEFAULT_CAP } from "./guard.ts";
import { StdoutSinkLive } from "./log.ts";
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

const program = Effect.fnUntraced(function* main(mode: TriageMode) {
  const transport = yield* Config.String("GMAIL_TRANSPORT").pipe(
    Config.withDefault("executor")
  );
  if (transport !== "executor" && transport !== "oauth") {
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
    cap: yield* Config.Number("CAP").pipe(Config.withDefault(DEFAULT_CAP)),
    healthDir: healthDir || stateDir,
    maxPerRun: yield* Config.Number("MAX_PER_RUN").pipe(Config.withDefault(40)),
    mode,
    stateDir,
  };
  const classifier = ClassifierLive.pipe(Layer.provide(StdoutSinkLive));
  const layers = Layer.mergeAll(gmail, classifier).pipe(
    Layer.provide([
      FetchHttpClient.layer,
      Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" }),
      NodeServices.layer,
    ])
  );
  return yield* runTriage(options).pipe(Effect.provide(layers));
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
  run: (mode: TriageMode) => Effect.Effect<number, unknown> = program
) =>
  Effect.gen(function* entry() {
    const envMode = yield* Config.option(Config.String("TRIAGE_MODE"));
    const mode = resolveTriageMode(Option.getOrUndefined(envMode), argv);
    if (mode === null) {
      yield* Console.error("TRIAGE FAILED: invalid_or_missing_mode");
      return 1;
    }
    return yield* run(mode);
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
