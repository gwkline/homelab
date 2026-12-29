// CLI entry: deterministic Gmail triage.
//
// Exit codes: 0 for a healthy run, a skipped lock, or graceful
// degradation; 1 for a write/verification/pipeline failure or the
// once-per-outage degraded-streak escalation.
//
// Transport selection: GMAIL_TRANSPORT=executor (the Mac-side
// production path; default) or oauth (the in-cluster target).
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Cause, Config, Console, Effect, Layer, Option } from "effect";
import { FetchHttpClient } from "effect/http";

import { ClassifierLive } from "./classifier.ts";
import { pipelineFailure, TriageError } from "./domain.ts";
import { ExecutorGmail } from "./gmail/executor.ts";
import { OAuthGmail } from "./gmail/oauth.ts";
import { DEFAULT_CAP } from "./guard.ts";
import { FileSinkLive, StdoutSinkLive } from "./log.ts";
import { runTriage } from "./pipeline.ts";

const DEFAULT_QUERY = "is:unread in:inbox";

type TriageMode = "dry-run" | "write";

const resolveTriageMode = (
  envMode: string | undefined,
  argv: readonly string[]
): TriageMode | null => {
  if (envMode !== undefined && envMode !== "dry-run" && envMode !== "write") {
    return null;
  }
  return argv.includes("--dry-run") ? "dry-run" : (envMode ?? null);
};

const program = Effect.fnUntraced(function* main(mode: TriageMode) {
  const transport = yield* Config.String("GMAIL_TRANSPORT").pipe(
    Config.withDefault("executor")
  );
  const sinkMode = yield* Config.String("LOG_SINK").pipe(
    Config.withDefault("stdout")
  );
  if (sinkMode !== "file" && sinkMode !== "stdout") {
    return yield* pipelineFailure(
      `LOG_SINK must be "file" or "stdout", not "${sinkMode}"`
    );
  }
  const sink = sinkMode === "stdout" ? StdoutSinkLive : FileSinkLive;
  if (transport !== "executor" && transport !== "oauth") {
    return yield* pipelineFailure(
      `GMAIL_TRANSPORT must be "executor" or "oauth", not "${transport}"`
    );
  }
  const gmail = transport === "oauth" ? OAuthGmail : ExecutorGmail;

  const home = yield* Config.String("HOME").pipe(Config.withDefault(""));
  const runsDir = yield* Config.String("RUNS_DIR").pipe(
    Config.withDefault(`${home}/git-dev/email-classifier-local/runs`)
  );

  const options = {
    cap: yield* Config.Number("CAP").pipe(Config.withDefault(DEFAULT_CAP)),
    degradedStreakEscalate: yield* Config.Number(
      "DEGRADED_STREAK_ESCALATE"
    ).pipe(Config.withDefault(12)),
    dryRun: mode === "dry-run",
    gmailBackoffSeconds: yield* Config.Number("GMAIL_BACKOFF_S").pipe(
      Config.withDefault(45)
    ),
    gmailRetries: yield* Config.Number("GMAIL_RETRIES").pipe(
      Config.withDefault(3)
    ),
    lockStaleSeconds: yield* Config.Number("LOCK_STALE_S").pipe(
      Config.withDefault(900)
    ),
    maxPerRun: yield* Config.Number("MAX_PER_RUN").pipe(Config.withDefault(40)),
    metaBatch: yield* Config.Number("META_BATCH").pipe(Config.withDefault(40)),
    metaPauseSeconds: yield* Config.Number("META_PAUSE_S").pipe(
      Config.withDefault(1.5)
    ),
    privateArtifacts: sinkMode === "file",
    query: yield* Config.String("QUERY").pipe(
      Config.withDefault(DEFAULT_QUERY)
    ),
    runsDir,
  };

  // The classifier logs scored rows through the sink, so the sink is a
  // dependency, not a parallel sibling: provide it to the classifier
  // before the merge (mergeAll builds layers in parallel).
  const withSink = ClassifierLive.pipe(Layer.provideMerge(sink));
  const layers = Layer.mergeAll(gmail, withSink).pipe(
    Layer.provideMerge([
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
