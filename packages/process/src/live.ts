import {
  Duration,
  Effect,
  Layer,
  PlatformError,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  CommandResult,
  CommandSpec,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
} from "./command.ts";
import type {
  CommandResult as Result,
  CommandSpec as Spec,
} from "./command.ts";
import { processError } from "./errors.ts";
import type { ProcessError } from "./errors.ts";
import { Process } from "./process.ts";

interface Captured {
  readonly bytes: number;
  readonly chunks: readonly Uint8Array[];
}

const decoder = new TextDecoder("utf-8");

const concat = (captured: Captured): Uint8Array => {
  const out = new Uint8Array(captured.bytes);
  let offset = 0;
  for (const chunk of captured.chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

const text = (bytes: Uint8Array): string => decoder.decode(bytes);

// A producer that outruns the cap fails the invocation rather than being
// truncated: a caller that sees a short answer could mistake a truncated
// listing for a complete one.
const append =
  (limit: number, label: string) =>
  (
    captured: Captured,
    chunk: Uint8Array
  ): Effect.Effect<Captured, ProcessError> => {
    const bytes = captured.bytes + chunk.length;
    return bytes > limit
      ? Effect.fail(
          processError("output", `${label} exceeded the ${limit}-byte limit`)
        )
      : Effect.succeed({ bytes, chunks: [...captured.chunks, chunk] });
  };

const capture = (
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  limit: number,
  label: string
): Effect.Effect<Uint8Array, ProcessError> =>
  Stream.runFoldEffect(
    stream,
    () => ({ bytes: 0, chunks: [] }),
    append(limit, label)
  ).pipe(
    Effect.mapError((error) =>
      PlatformError.isPlatformError(error)
        ? processError("io", `cannot read the process ${label}`)
        : error
    ),
    Effect.map((captured) => concat(captured))
  );

const environment = (
  spec: Spec
): Record<string, string | Redacted.Redacted<string>> => {
  const env: Record<string, string | Redacted.Redacted<string>> = {
    ...spec.env,
  };
  for (const [name, value] of Object.entries(spec.secrets ?? {})) {
    env[name] = Redacted.make(value);
  }
  return env;
};

type SecretCheck =
  | { readonly _tag: "ok" }
  | { readonly _tag: "empty"; readonly name: string }
  | { readonly _tag: "leak"; readonly name: string };

const checkSecrets = (spec: Spec): SecretCheck => {
  for (const [name, value] of Object.entries(spec.secrets ?? {})) {
    if (value.length === 0) {
      return { _tag: "empty", name };
    }
    const argv = [spec.command, ...spec.args];
    if (argv.some((part) => part.includes(value))) {
      return { _tag: "leak", name };
    }
  }
  return { _tag: "ok" };
};

interface Bounds {
  readonly maxOutputBytes: number;
  readonly timeoutMs: number;
}

const bounds = (spec: Spec): Bounds | null => {
  const timeoutMs = spec.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = spec.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  return timeoutMs > 0 && maxOutputBytes > 0
    ? { maxOutputBytes, timeoutMs }
    : null;
};

const commandOf = (spec: Spec) =>
  ChildProcess.make(spec.command, spec.args, {
    cwd: spec.cwd,
    env: environment(spec),
    // Inherit PATH and the rest of the deployed environment, then apply the
    // caller's values and secrets on top.
    extendEnv: true,
    forceKillAfter: "2 seconds",
    stdin:
      spec.stdin === undefined
        ? "ignore"
        : Stream.encodeText(Stream.make(spec.stdin)),
  });

// The child is scoped to this invocation, so a timeout, a full output pipe
// or a caller interruption releases the whole process group. The stdio
// streams are consumed concurrently with the exit wait; an unread pipe would
// otherwise block a chatty child before it could exit.
const execute = (
  spawner: ChildProcessSpawner["Service"],
  spec: Spec,
  maxOutputBytes: number
): Effect.Effect<Result, ProcessError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner
        .spawn(commandOf(spec))
        .pipe(
          Effect.mapError(() =>
            processError("spawn", `cannot start ${spec.command}`)
          )
        );
      const captured = yield* Effect.all(
        {
          exitCode: handle.exitCode.pipe(
            Effect.mapError(() =>
              processError("signal", `${spec.command} did not exit normally`)
            )
          ),
          stderr: capture(handle.stderr, maxOutputBytes, "stderr"),
          stdout: capture(handle.stdout, maxOutputBytes, "stdout"),
        },
        { concurrency: "unbounded" }
      );
      return {
        command: spec.command,
        exitCode: captured.exitCode,
        stderr: text(captured.stderr),
        stdout: text(captured.stdout),
        ...(spec.preserveStdoutBytes ? { stdoutBytes: captured.stdout } : {}),
      };
    })
  );

const run = (
  spawner: ChildProcessSpawner["Service"],
  input: Spec
): Effect.Effect<Result, ProcessError> =>
  Effect.gen(function* () {
    const spec = yield* Schema.decodeEffect(CommandSpec)(input).pipe(
      Effect.mapError(() =>
        processError("decode", "the command specification is invalid")
      )
    );
    const checked = checkSecrets(spec);
    if (checked._tag === "empty") {
      return yield* processError(
        "config",
        `the secret ${checked.name} has no value`
      );
    }
    if (checked._tag === "leak") {
      return yield* processError(
        "secret",
        `the secret ${checked.name} appears in the command arguments`
      );
    }
    const limit = bounds(spec);
    if (limit === null) {
      return yield* processError(
        "config",
        "the timeout and output limit must be positive"
      );
    }
    const outcome = yield* Effect.timeoutOption(
      execute(spawner, spec, limit.maxOutputBytes),
      Duration.millis(limit.timeoutMs)
    );
    if (outcome._tag === "None") {
      return yield* processError(
        "timeout",
        `${spec.command} timed out after ${limit.timeoutMs} ms`
      );
    }
    return yield* Schema.decodeEffect(CommandResult)(outcome.value).pipe(
      Effect.mapError(() =>
        processError("decode", "the process result did not match the contract")
      )
    );
  });

export const ProcessLive: Layer.Layer<Process, never, ChildProcessSpawner> =
  Layer.effect(
    Process,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner;
      return Process.of({
        run: (spec) => run(spawner, spec),
      });
    })
  );
