import path from "node:path";

import type {
  Command,
  CommandResult,
  CommandSpec,
} from "@homelab/process/command";
import { Process } from "@homelab/process/process";
import { Console, Data, Effect, Stream } from "effect";
import { ChildProcess } from "effect/process";

export type TickEnv = Readonly<Record<string, string | undefined>>;

export class TickFailure extends Data.TaggedError("TickFailure")<{
  readonly code: number;
}> {}

export const trimOutput = (text: string): string => text.replace(/\n+$/u, "");

export const redact = (text: string, token: string | undefined): string =>
  token ? text.replaceAll(token, "***") : text;

export const writeOutput = (text: string, error = false) => {
  const output = trimOutput(text);
  if (!output) {
    return Effect.void;
  }
  return error ? Console.error(output) : Console.log(output);
};

export const commands = Effect.fnUntraced(function* commands(env: TickEnv) {
  const boundary = yield* Process;
  const seconds = Number(env.FACTORY_GH_TIMEOUT || "60");
  const raw = (
    command: Command,
    args: readonly string[],
    options: Omit<CommandSpec, "args" | "command" | "timeoutMs"> = {}
  ) =>
    boundary
      .run({
        args,
        command,
        timeoutMs: { gh: seconds * 1000, git: 300_000, kubectl: 120_000 }[
          command
        ],
        ...options,
        secrets: {
          ...(env.GH_TOKEN ? { GH_TOKEN: env.GH_TOKEN } : {}),
          ...options.secrets,
        },
      })
      .pipe(
        Effect.match({
          onFailure: (error): CommandResult => ({
            command,
            exitCode:
              new Map([
                ["timeout", 124],
                ["spawn", 127],
              ]).get(error.kind) ?? 1,
            stderr: error.message,
            stdout: "",
          }),
          onSuccess: (result) => result,
        })
      );
  const text = Effect.fnUntraced(function* text(
    command: Command,
    args: readonly string[],
    fallback?: string,
    options?: Omit<CommandSpec, "args" | "command" | "timeoutMs">
  ) {
    const result = yield* raw(command, args, options);
    if (result.exitCode !== 0 && fallback !== undefined) {
      return fallback;
    }
    if (fallback === undefined) {
      yield* writeOutput(redact(result.stderr, env.GH_TOKEN), true);
    }
    if (result.exitCode !== 0) {
      return yield* new TickFailure({ code: result.exitCode });
    }
    return trimOutput(result.stdout);
  });
  return { raw, text };
});
export type TickCommands = Effect.Success<ReturnType<typeof commands>>;

export const legacyCommand = Effect.fnUntraced(function* legacyCommand(
  executable: string,
  args: readonly string[],
  env?: Record<string, string>
) {
  return yield* Effect.scoped(
    Effect.gen(function* captureLegacyOutput() {
      const child = yield* ChildProcess.make(executable, args, {
        env,
        extendEnv: true,
        forceKillAfter: "2 seconds",
      });
      return yield* Effect.all(
        {
          code: child.exitCode,
          output: Stream.mkString(Stream.decodeText(child.all)),
        },
        { concurrency: "unbounded" }
      );
    })
  );
});

export const legacyKnowledge = (
  directory: string,
  repo: string,
  issuePath: string,
  outPath: string,
  token: string | undefined
) =>
  legacyCommand("sh", [
    path.join(directory, "knowledge-context.sh"),
    repo,
    issuePath,
    outPath,
  ]).pipe(
    Effect.flatMap(({ output }) => writeOutput(redact(output, token))),
    Effect.ignore
  );
