// Log sinks for the prediction log. The classifier and the auto-archive
// step both append JSONL rows here — the feedback loop a future retrain
// reconciles against what actually happened to the mail.
//
// FileSink appends to EMAIL_CLASSIFIER_LOG (Mac default
// ~/git-dev/email-classifier-local/predictions/predictions.jsonl — the
// same file the Python pipeline writes). StdoutSink emits aggregate counts
// instead, for shared logs. LOG_SINK=file|stdout selects (default stdout).
import { Config, Console, Context, Effect, FileSystem, Layer } from "effect";

import type { LogRow, LogSinkService } from "./domain.ts";
import { pipelineFailure } from "./domain.ts";

const DEFAULT_LOG_SUFFIX =
  "git-dev/email-classifier-local/predictions/predictions.jsonl";

export class LogSink extends Context.Service<LogSink, LogSinkService>()(
  "homelab/email-triage/LogSink"
) {}

const encodeRow = (row: LogRow): string => `${JSON.stringify(row)}\n`;

const encodeSummary = (rows: readonly LogRow[]): string =>
  JSON.stringify({
    auto_archived: rows.filter((row) => "auto_archive" in row).length,
    event: "triage_log_summary",
    total: rows.length,
  });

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

export const StdoutSinkLive = Layer.succeed(LogSink, {
  append: (rows: readonly LogRow[]) =>
    Effect.gen(function* appendRows() {
      if (rows.length === 0) {
        return;
      }
      yield* Console.log(encodeSummary(rows));
    }),
});
