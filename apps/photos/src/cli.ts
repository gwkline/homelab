import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Exit, Runtime } from "effect";
import { CliConfig, CliOutput, Command, GlobalFlag } from "effect/cli";

export const isMain = (url: string, main?: boolean) =>
  main ??
  (process.argv[1] !== undefined &&
    fileURLToPath(url) === realpathSync(process.argv[1]));

export const run = <Name extends string, I, C, E>(
  command: Command.Command<Name, I, C, E, NodeServices.NodeServices>
) =>
  NodeRuntime.runMain(
    Command.run(command, { version: "0.1.0" }).pipe(
      Effect.provideService(CliOutput.Presenter, {
        present: (event) =>
          event._tag === "InvalidInvocation" ||
          (event._tag === "Help" && event.reason === "Implicit")
            ? Console.error(
                `usage: ${event.helpDoc.usage}\n${event.commandPath.join(" ")}: error: invalid arguments`
              )
            : CliOutput.defaultPresenter.present(event),
      }),
      Effect.provide([
        CliConfig.layer({ builtIns: [GlobalFlag.Help] }),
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

export const print = (output: string, exitCode: number) =>
  Effect.andThen(
    Console.log(output),
    Effect.sync(() => {
      process.exitCode = exitCode;
    })
  );

export const printStatus = (status: string, exitCode: number) =>
  print(`{"status": "${status}"}`, exitCode);
