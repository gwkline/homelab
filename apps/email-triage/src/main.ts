// CLI entry: deterministic Gmail triage as a node command.
//
//   node --experimental-strip-types apps/email-triage/src/main.ts [--dry-run]
//
// Exit codes: 0 for a healthy run, a skipped lock, or graceful
// degradation; 1 for a write/verification/pipeline failure or the
// once-per-outage degraded-streak escalation.
//
// Transport selection: GMAIL_TRANSPORT=executor (the Mac-side
// production path; default) or oauth (the in-cluster target).
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import {
  NodeHttpClient,
  NodeRuntime,
  NodeServices,
} from "@effect/platform-node";
import { Config, Console, Effect, Layer } from "effect";

import { ClassifierLive } from "./classifier.ts";
import { pipelineFailure, TriageError } from "./domain.ts";
import { ExecutorGmail } from "./gmail/executor.ts";
import { OAuthGmail } from "./gmail/oauth.ts";
import { DEFAULT_CAP } from "./guard.ts";
import { FileSinkLive, StdoutSinkLive } from "./log.ts";
import { runTriage } from "./pipeline.ts";

const DEFAULT_QUERY = "is:unread in:inbox";

const program = Effect.gen(function* main() {
  const transport = yield* Config.String("GMAIL_TRANSPORT").pipe(
    Config.withDefault("executor")
  );
  const sinkMode = yield* Config.String("LOG_SINK").pipe(
    Config.withDefault("file")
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
    dryRun: process.argv.includes("--dry-run"),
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
    Layer.provideMerge(NodeHttpClient.layerUndici),
    Layer.provideMerge(NodeServices.layer)
  );

  return yield* runTriage(options).pipe(Effect.provide(layers));
});

// Run only when invoked directly (the Docker ENTRYPOINT), never on import.
const [, invoked] = process.argv;
if (invoked && pathToFileURL(realpathSync(invoked)).href === import.meta.url) {
  program.pipe(
    Effect.match({
      onFailure: (error) => {
        if (error instanceof TriageError) {
          const where = error.kind === "gmail" ? "gmail" : "pipeline";
          return {
            code: 1,
            line: `TRIAGE FAILED (${where}): ${error.message}`,
          };
        }
        return { code: 1, line: `TRIAGE FAILED: ${String(error)}` };
      },
      onSuccess: (code) => ({ code, line: null }),
    }),
    Effect.tap(({ code, line }) =>
      Effect.gen(function* report() {
        if (line !== null) {
          yield* Console.error(line);
        }
        if (code !== 0) {
          yield* Console.error(`TRIAGE FAILED: exit ${code}`);
        }
      })
    ),
    Effect.tap(({ code }) =>
      Effect.sync(() => {
        process.exitCode = code;
      })
    ),
    NodeRuntime.runMain
  );
}
