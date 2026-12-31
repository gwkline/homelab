import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Exit, Runtime, Stdio } from "effect";
import { CliConfig, CliOutput, Command, GlobalFlag } from "effect/cli";

export const isMain = (url: string, main?: boolean) =>
  main ??
  (process.argv[1] !== undefined &&
    fileURLToPath(url) === realpathSync(process.argv[1]));

interface CliUsage {
  readonly help: string;
  readonly invalid: string;
  readonly builtInHelp?: boolean;
  readonly prepareArgs?: (args: readonly string[]) => readonly string[];
}

export const run = <Name extends string, I, C, E>(
  command: Command.Command<Name, I, C, E, NodeServices.NodeServices>,
  usage?: string | CliUsage
) => {
  const config = { version: "0.1.0" };
  const presentation =
    typeof usage === "string" ? { help: usage, invalid: usage } : usage;
  const prepareArgs = presentation?.prepareArgs;
  const program = prepareArgs
    ? Stdio.Stdio.use(({ args }) =>
        args.pipe(
          Effect.map(prepareArgs),
          Effect.flatMap(Command.runWith(command, config))
        )
      )
    : Command.run(command, config);
  return NodeRuntime.runMain(
    program.pipe(
      Effect.provideService(CliOutput.Presenter, {
        present: (event) => {
          if (
            event._tag === "InvalidInvocation" ||
            (event._tag === "Help" && event.reason === "Implicit")
          ) {
            return Console.error(
              presentation?.invalid ??
                `usage: ${event.helpDoc.usage}\n${event.commandPath.join(" ")}: error: invalid arguments`
            );
          }
          return presentation !== undefined && event._tag === "Help"
            ? Console.log(presentation.help)
            : CliOutput.defaultPresenter.present(event);
        },
      }),
      Effect.provide([
        CliConfig.layer({
          builtIns:
            presentation?.builtInHelp === false ? [] : [GlobalFlag.Help],
        }),
        NodeServices.layer,
      ])
    ),
    {
      disableErrorReporting: true,
      teardown: (exit, onExit) => {
        if (Exit.hasInterrupts(exit)) {
          return Runtime.defaultTeardown(exit, onExit);
        }
        if (Exit.isFailure(exit)) {
          process.exitCode = 2;
        }
        onExit(0);
      },
    }
  );
};

export const setExitCode = (exitCode: number) =>
  Effect.sync(() => {
    process.exitCode = exitCode;
  });

export const print = (output: string, exitCode: number) =>
  Effect.andThen(Console.log(output), setExitCode(exitCode));

export const printStatus = (status: string, exitCode: number) =>
  print(`{"status": "${status}"}`, exitCode);
