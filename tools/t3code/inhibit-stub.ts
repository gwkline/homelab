#!/usr/bin/env node
import { constants } from "node:os";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Cause, Data, Duration, Effect, Exit, Option, Schema } from "effect";
import { ChildProcess } from "effect/process";
import type {
  ChildProcessSpawner,
  ExitStatus,
} from "effect/process/ChildProcessSpawner";

// The T3 runtime spawns `systemd-inhibit` to hold a sleep-inhibit lock while a
// long command runs. The image has no systemd, so this stub stands in: it runs
// the command after the options and, when there is nothing to run, holds the
// lock until it is signalled.
export const InhibitPlanSchema = Schema.Union([
  Schema.TaggedStruct("hold", {}),
  Schema.TaggedStruct("run", {
    args: Schema.Array(Schema.String),
    command: Schema.String,
  }),
]);
export type InhibitPlan = typeof InhibitPlanSchema.Type;

export const InhibitErrorKindSchema = Schema.Literals(["decode", "signal"]);
export type InhibitErrorKind = typeof InhibitErrorKindSchema.Type;

export class InhibitError extends Data.TaggedError("InhibitError")<{
  readonly kind: InhibitErrorKind;
  readonly message: string;
}> {}

const inhibitError = (kind: InhibitErrorKind, message: string): InhibitError =>
  new InhibitError({ kind, message });

// `systemd-inhibit` is called with the options first. Only the leading tokens
// are skipped: `--opt=value` and a bare `--opt` are one token each, so the
// value of a separated option is mistakenly treated as the command. That is
// the original helper's behaviour, and the 127 fallback below is what makes it
// hold instead of dying.
export const parseInhibitArgs = (
  argv: readonly string[]
): Effect.Effect<InhibitPlan, InhibitError> =>
  Effect.gen(function* parseInhibitArgsProgram() {
    const words = yield* Schema.decodeEffect(Schema.Array(Schema.String))(
      argv
    ).pipe(
      Effect.mapError(() =>
        inhibitError("decode", "the inhibit arguments are invalid")
      )
    );
    let index = 0;
    for (const word of words) {
      if (word === "--") {
        index += 1;
        break;
      }
      if (word.startsWith("-")) {
        index += 1;
        continue;
      }
      break;
    }
    const command = words[index];
    return command === undefined
      ? { _tag: "hold" }
      : { _tag: "run", args: words.slice(index + 1), command };
  });

// A process killed by a signal is reported by the shell as 128 plus the
// signal's number. The numbers come from the host, not from a table this
// module would have to keep in sync with every platform.
const signalNumbers: Readonly<Record<string, number | undefined>> =
  constants.signals;

const signaledCode = (
  signal: ChildProcess.Signal
): Effect.Effect<number, InhibitError> => {
  const number = signalNumbers[signal];
  return number === undefined
    ? Effect.fail(
        inhibitError("signal", "the child was killed by an unknown signal")
      )
    : Effect.succeed(128 + number);
};

// A spawn failure is not always a crash: the shell reports a missing binary as
// 127 (and the stub then holds) and every other failure to execute as 126,
// which it passes through. Reproducing the codes keeps the runtime's reaction
// to a bad spawn identical.
const spawnCode = (error: { readonly reason: { readonly _tag: string } }) =>
  error.reason._tag === "NotFound" ? 127 : 126;

const exitCodeOf = (status: ExitStatus): Effect.Effect<number, InhibitError> =>
  status._tag === "Exited"
    ? Effect.succeed(status.code)
    : signaledCode(status.signal);

const runCommand = (
  command: string,
  args: readonly string[]
): Effect.Effect<number, InhibitError, ChildProcessSpawner> =>
  Effect.gen(function* runCommandProgram() {
    const attempt = yield* Effect.exit(
      Effect.scoped(
        Effect.gen(function* spawnCommand() {
          const handle = yield* ChildProcess.make(command, args, {
            extendEnv: true,
            stderr: "inherit",
            stdin: "inherit",
            stdout: "inherit",
          });
          return yield* handle.exitStatus;
        })
      )
    );
    if (Exit.isSuccess(attempt)) {
      return yield* exitCodeOf(attempt.value);
    }
    const failure = Cause.findErrorOption(attempt.cause);
    if (Option.isSome(failure)) {
      return spawnCode(failure.value);
    }
    return yield* inhibitError("signal", "the child could not be observed");
  });

// The original stub `exec`s `sleep 2147483647`, so the process must stay alive
// until a signal ends it. A pending Effect sleep alone does not keep the Node
// event loop alive, so wake periodically: each timer holds the process open
// and the loop never finishes.
const holdLock: Effect.Effect<void> = Effect.forever(
  Effect.sleep(Duration.hours(1))
);

// Exit code 127 is the shell's "command not found"; the original stub treats it
// as a misread option value and holds the lock rather than dying. Every other
// status is the command's answer and is returned unchanged.
const shouldHold = (code: number): boolean => code === 127;

export const inhibit = (
  argv: readonly string[]
): Effect.Effect<void, InhibitError, ChildProcessSpawner> =>
  Effect.gen(function* inhibitProgram() {
    const plan = yield* parseInhibitArgs(argv);
    if (plan._tag === "hold") {
      return yield* holdLock;
    }
    const code = yield* runCommand(plan.command, plan.args);
    if (shouldHold(code)) {
      return yield* holdLock;
    }
    yield* Effect.sync(() => {
      process.exitCode = code;
    });
  });

// Only run when this file is the program. Importing it for its decision logic
// in a test must not hold a lock or spawn anything.
if (import.meta.main) {
  NodeRuntime.runMain(
    inhibit(process.argv.slice(2)).pipe(Effect.provide(NodeServices.layer))
  );
}
