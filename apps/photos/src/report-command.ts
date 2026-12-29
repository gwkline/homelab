import type { NodeServices } from "@effect/platform-node";
import { Console, Data, Effect } from "effect";
import type { Command } from "effect/cli";

import { run, setExitCode } from "./cli.ts";

export class ReportUnavailable extends Data.TaggedError("ReportUnavailable") {}

const invalidUsage = (usage: string) =>
  `usage: ${usage}\nerror: invalid arguments`;

export const reportUsageError = (usage: string) =>
  Console.error(invalidUsage(usage)).pipe(Effect.andThen(setExitCode(2)));

export const reportOutcome = <R>(
  program: Effect.Effect<void, ReportUnavailable, R>,
  unavailable: Effect.Effect<void>
) =>
  program.pipe(
    Effect.catchTag("ReportUnavailable", () =>
      unavailable.pipe(Effect.andThen(setExitCode(1)))
    )
  );

export const runReportCommand = <Name extends string, I, C, E>(
  command: Command.Command<Name, I, C, E, NodeServices.NodeServices>,
  usage: string,
  options?: {
    readonly builtInHelp?: boolean;
    readonly prepareArgs: (args: readonly string[]) => readonly string[];
  }
) =>
  run(command, {
    ...options,
    help: `usage: ${usage}`,
    invalid: invalidUsage(usage),
  });
