import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { Data, Effect, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

export const isMain = (url: string): boolean => {
  const [, entry] = process.argv;
  return entry !== undefined && pathToFileURL(realpathSync(entry)).href === url;
};

export const setExitCode = (code: number) =>
  Effect.sync(() => {
    process.exitCode = code;
  });

class CommandFailure extends Data.TaggedError("CommandFailure")<{
  readonly message: string;
  readonly stdout: string;
  readonly stderr: string;
}> {}

export const runCommand = Effect.fnUntraced(function* runCommand(
  command: string,
  args: string[],
  options: { readonly cwd: string; readonly quiet?: boolean }
) {
  const spawner = yield* ChildProcessSpawner;
  const stdio = options.quiet ? "ignore" : "pipe";
  const child = yield* spawner.spawn(
    ChildProcess.make(command, args, {
      cwd: options.cwd,
      stderr: stdio,
      stdin: "ignore",
      stdout: stdio,
    })
  );
  const { exitCode, stdout, stderr } = yield* Effect.all(
    {
      exitCode: child.exitCode,
      stderr: child.stderr.pipe(Stream.decodeText(), Stream.mkString),
      stdout: child.stdout.pipe(Stream.decodeText(), Stream.mkString),
    },
    { concurrency: "unbounded" }
  );
  if (exitCode !== 0) {
    return yield* new CommandFailure({
      message: `Command failed: ${[command, ...args].join(" ")}${stderr ? `\n${stderr}` : ""}`,
      stderr,
      stdout,
    });
  }
  return stdout;
}, Effect.scoped);
