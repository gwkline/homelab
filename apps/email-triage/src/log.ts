// Log sinks for the prediction log. The classifier and the auto-archive
// step both append JSONL rows here — the feedback loop a future retrain
// reconciles against what actually happened to the mail.
//
// FileSink appends to EMAIL_CLASSIFIER_LOG (Mac default
// ~/git-dev/email-classifier-local/predictions/predictions.jsonl — the
// same file the Python pipeline writes). StdoutSink emits JSON lines to
// stdout instead, for cluster mode where `kubectl logs` collects them.
// LOG_SINK=file|stdout selects (default file).
import { Config, Console, Context, Effect, FileSystem, Layer } from "effect";

import type { LogRow, LogSinkService } from "./domain.ts";
import { pipelineFailure } from "./domain.ts";

const DEFAULT_LOG_SUFFIX =
  "git-dev/email-classifier-local/predictions/predictions.jsonl";

export class LogSink extends Context.Service<LogSink, LogSinkService>()(
  "homelab/email-triage/LogSink"
) {}

const encodeRow = (row: LogRow): string => `${JSON.stringify(row)}\n`;

export const FileSinkLive = Layer.effect(
  LogSink,
  Effect.gen(function* buildFileSink() {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* Config.String("HOME").pipe(Config.withDefault(""));
    const logPath = yield* Config.String("EMAIL_CLASSIFIER_LOG").pipe(
      Config.withDefault(`${home}/${DEFAULT_LOG_SUFFIX}`)
    );
    const directory = logPath.slice(0, logPath.lastIndexOf("/"));

    const service = {
      append: (rows: readonly LogRow[]) =>
        Effect.gen(function* appendRows() {
          if (rows.length === 0) {
            return;
          }
          yield* fs
            .makeDirectory(directory, { recursive: true })
            .pipe(
              Effect.mapError((error) =>
                pipelineFailure(
                  `cannot create log directory ${directory}: ${error._tag}`
                )
              )
            );
          yield* fs
            .writeFileString(logPath, rows.map(encodeRow).join(""), {
              flag: "a",
            })
            .pipe(
              Effect.mapError((error) =>
                pipelineFailure(
                  `cannot append to prediction log ${logPath}: ${error._tag}`
                )
              )
            );
        }),
    };
    return service;
  })
);

// Cluster mode: one JSON line per row on stdout, for kubectl logs.
export const StdoutSinkLive = Layer.succeed(LogSink, {
  append: (rows: readonly LogRow[]) =>
    Effect.gen(function* appendRows() {
      for (const row of rows) {
        yield* Console.log(encodeRow(row).trimEnd());
      }
    }),
});
