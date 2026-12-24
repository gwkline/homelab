import { Effect, Layer, Sink, Stream } from "effect";
import type { ChildProcess } from "effect/process";
import {
  ChildProcessSpawner,
  ExitCode,
  make,
  makeHandle,
  ProcessId,
} from "effect/process/ChildProcessSpawner";

export const fakeSpawner = (
  respond: (
    command: ChildProcess.StandardCommand,
    input?: string
  ) => {
    readonly code?: number;
    readonly output?: string;
  }
) =>
  Layer.succeed(
    ChildProcessSpawner,
    make((command) =>
      Effect.gen(function* () {
        if (command._tag !== "StandardCommand") {
          return yield* Effect.die("Expected a single command");
        }
        const { stdin } = command.options;
        const input = Stream.isStream(stdin)
          ? yield* stdin.pipe(Stream.decodeText(), Stream.mkString)
          : undefined;
        const { code = 0, output = "" } = respond(command, input);
        const stdout = Stream.encodeText(Stream.make(output));
        return makeHandle({
          all: stdout,
          exitCode: Effect.succeed(ExitCode(code)),
          exitStatus: Effect.succeed({ _tag: "Exited", code: ExitCode(code) }),
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          pid: ProcessId(1),
          stderr: Stream.empty,
          stdin: Sink.drain,
          stdout,
          unref: Effect.succeed(Effect.void),
        });
      })
    )
  );
