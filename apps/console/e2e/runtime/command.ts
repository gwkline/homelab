import { Console, Context, Effect, Layer, Stream } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { fail, SmokeError } from "./smoke-error.ts";

interface CaptureOptions {
  readonly stdin?: string;
  readonly timeoutMs?: number;
}

interface CommandResult {
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}

export const captured = Effect.fnUntraced(
  function* (
    command: string,
    args: readonly string[],
    env: Record<string, string>,
    options: CaptureOptions = {}
  ) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(command, args, {
        env,
        extendEnv: true,
        forceKillAfter: "2 seconds",
        stdin:
          options.stdin === undefined
            ? "ignore"
            : Stream.encodeText(Stream.make(options.stdin)),
      })
    );
    return yield* Effect.all(
      {
        exitCode: child.exitCode,
        stderr: Stream.mkString(Stream.decodeText(child.stderr)),
        stdout: Stream.mkString(Stream.decodeText(child.stdout)),
      },
      { concurrency: "unbounded" }
    );
  },
  Effect.scoped,
  (effect, command, _args, _env, options?: CaptureOptions) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: options?.timeoutMs ?? 30_000,
        orElse: () => fail(`${command} timed out`),
      })
    )
);

export class Kubectl extends Context.Service<
  Kubectl,
  {
    readonly run: (
      args: readonly string[],
      env: Record<string, string>,
      options?: CaptureOptions
    ) => Effect.Effect<CommandResult, PlatformError | SmokeError>;
  }
>()("homelab/console-e2e/Kubectl") {
  static readonly layer = Layer.effect(
    Kubectl,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      return Kubectl.of({
        run: (args, env, options) =>
          captured("kubectl", args, env, options).pipe(
            Effect.provideService(
              ChildProcessSpawner.ChildProcessSpawner,
              spawner
            )
          ),
      });
    })
  );
}

export const consoleKubectl = (env: Record<string, string>) =>
  Effect.fnUntraced(function* (
    args: readonly string[],
    options: CaptureOptions = {}
  ) {
    const kubectl = yield* Kubectl;
    const result = yield* kubectl.run(args, env, options);
    if (result.stderr !== "") {
      yield* Console.error(result.stderr.replace(/\n+$/u, ""));
    }
    yield* checkStatus("kubectl", args, result.exitCode);
    return result.stdout.replace(/\n+$/u, "");
  });

const checkStatus = (
  command: string,
  args: readonly string[],
  status: number
) =>
  status === 0
    ? Effect.void
    : new SmokeError({
        message: `ERROR: Console runtime smoke failed: ${command} ${args[0]} (status ${status})`,
        status,
      });

export const external = Effect.fnUntraced(function* (
  command: string,
  args: readonly string[],
  options: ChildProcess.CommandOptions = {}
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(command, args, {
      forceKillAfter: "2 seconds",
      stderr: "inherit",
      stdout: "inherit",
      ...options,
    })
  );
  yield* checkStatus(command, args, yield* child.exitCode);
}, Effect.scoped);
