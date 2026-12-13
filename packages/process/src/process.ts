import { Context, Effect } from "effect";

import type { CommandResult, CommandSpec } from "./command.ts";
import type { ProcessError } from "./errors.ts";
import { processError } from "./errors.ts";

// The one boundary through which the apps run git, kubectl and gh. Callers
// hand over argv and configuration; the live layer owns the child's
// lifecycle, timeout, output caps and secret handling, so no app re-invents
// them.
export class Process extends Context.Service<
  Process,
  {
    readonly run: (
      spec: CommandSpec
    ) => Effect.Effect<CommandResult, ProcessError>;
  }
>()("homelab/Process") {}

// A command's exit code is part of its answer; this is the opt-in for the
// callers that treat non-zero as failure. The message names the command and
// the code only, never the output.
export const expectSuccess = (
  result: CommandResult
): Effect.Effect<CommandResult, ProcessError> =>
  result.exitCode === 0
    ? Effect.succeed(result)
    : Effect.fail(
        processError(
          "exit",
          `${result.command} exited with code ${result.exitCode}`
        )
      );
