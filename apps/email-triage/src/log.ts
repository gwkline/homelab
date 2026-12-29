import { Console, Context, Effect, Layer } from "effect";

import type { LogRow, LogSinkService } from "./domain.ts";
import type { MessagePage } from "./gmail/transport.ts";

export const logSummaryCoverage = (
  page: MessagePage,
  previouslyScored: number,
  scored: number
) =>
  page.coverage
    ? Console.log(
        JSON.stringify({
          backlogRemaining: page.coverage.backlogRemaining,
          event: "triage_summary_coverage",
          multiMessage: page.coverage.multiMessage,
          previouslyScored,
          returned: page.coverage.returned,
          scored,
          skipped: page.coverage.skipped,
        })
      )
    : Effect.void;

export class LogSink extends Context.Service<LogSink, LogSinkService>()(
  "homelab/email-triage/LogSink"
) {}

const encodeSummary = (rows: readonly LogRow[]): string =>
  JSON.stringify({
    auto_archived: rows.filter((row) => "auto_archive" in row).length,
    event: "triage_log_summary",
    total: rows.length,
  });
export const StdoutSinkLive = Layer.succeed(LogSink, {
  append: (rows: readonly LogRow[]) =>
    Effect.gen(function* appendRows() {
      if (rows.length === 0) {
        return;
      }
      yield* Console.log(encodeSummary(rows));
    }),
});
