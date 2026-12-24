import { Data, Effect, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

class FixtureCommandFailure extends Data.TaggedError("FixtureCommandFailure")<{
  readonly message: string;
}> {}

export const runFixtureCommand = Effect.fnUntraced(function* runFixtureCommand(
  command: string,
  args: readonly string[],
  options: ChildProcess.CommandOptions = {}
) {
  const spawner = yield* ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* collectOutput() {
      const child = yield* spawner.spawn(
        ChildProcess.make(command, args, {
          extendEnv: true,
          forceKillAfter: "2 seconds",
          ...options,
        })
      );
      return yield* Effect.all(
        {
          code: child.exitCode,
          output: child.all.pipe(Stream.decodeText(), Stream.mkString),
        },
        { concurrency: "unbounded" }
      );
    })
  );
});

export const checkedFixtureCommand = Effect.fnUntraced(
  function* checkedFixtureCommand(
    command: string,
    args: readonly string[],
    options: ChildProcess.CommandOptions = {}
  ) {
    const { code, output } = yield* runFixtureCommand(command, args, options);
    if (code !== 0) {
      return yield* new FixtureCommandFailure({
        message: `${command} ${args.join(" ")} exited ${code}\n${output}`,
      });
    }
    return output;
  }
);
