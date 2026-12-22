import {
  Context,
  Duration,
  Effect,
  Layer,
  PlatformError,
  Redacted,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { HostOpsError } from "./errors.ts";
import { hostOpsError } from "./errors.ts";

export interface HostCommandSpec {
  readonly args: readonly string[];
  readonly command: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly inheritStdio?: boolean;
  readonly secrets?: Readonly<Record<string, string>>;
  readonly stdin?: string;
  readonly timeoutMs?: number;
}

export interface HostCommandResult {
  readonly command: string;
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}

export interface HostExecShape {
  readonly hasBinary: (name: string) => Effect.Effect<boolean>;
  readonly run: (
    spec: HostCommandSpec
  ) => Effect.Effect<HostCommandResult, HostOpsError>;
}

export class HostExec extends Context.Service<HostExec, HostExecShape>()(
  "homelab/HostOps/HostExec"
) {}

const DEFAULT_TIMEOUT_MS = 600_000;
const decoder = new TextDecoder("utf-8");

const concatChunks = (chunks: readonly Uint8Array[]): Uint8Array => {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

const readStream = (
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  label: string
): Effect.Effect<string, HostOpsError> =>
  Stream.runFold(
    stream,
    () => [] as Uint8Array[],
    (acc, chunk) => {
      acc.push(chunk);
      return acc;
    }
  ).pipe(
    Effect.mapError((error) =>
      PlatformError.isPlatformError(error)
        ? hostOpsError("io", `cannot read child ${label}`)
        : hostOpsError("io", `failed reading child ${label}`)
    ),
    Effect.map((chunks) => decoder.decode(concatChunks(chunks)))
  );

const buildEnv = (
  spec: HostCommandSpec
): Record<string, string | Redacted.Redacted<string>> => {
  const env: Record<string, string | Redacted.Redacted<string>> = {
    ...spec.env,
  };
  for (const [key, value] of Object.entries(spec.secrets ?? {})) {
    env[key] = Redacted.make(value);
  }
  return env;
};

const executeCommand = (
  spawner: ChildProcessSpawner["Service"],
  spec: HostCommandSpec
): Effect.Effect<HostCommandResult, HostOpsError> =>
  Effect.scoped(
    Effect.gen(function* executeCommandProgram() {
      let stdinOption: "inherit" | "ignore" | Stream.Stream<Uint8Array>;
      if (spec.stdin !== undefined) {
        stdinOption = Stream.encodeText(Stream.make(spec.stdin));
      } else if (spec.inheritStdio) {
        stdinOption = "inherit";
      } else {
        stdinOption = "ignore";
      }
      const proc = ChildProcess.make(spec.command, [...spec.args], {
        cwd: spec.cwd,
        detached: !spec.inheritStdio && spec.command !== "sudo",
        env: buildEnv(spec),
        extendEnv: true,
        forceKillAfter: "2 seconds",
        stderr: spec.inheritStdio ? "inherit" : "pipe",
        stdin: stdinOption,
        stdout: spec.inheritStdio ? "inherit" : "pipe",
      });
      const handle = yield* spawner
        .spawn(proc)
        .pipe(
          Effect.mapError(() =>
            hostOpsError("process", `cannot start ${spec.command}`)
          )
        );
      if (spec.inheritStdio) {
        const exitCode = yield* handle.exitCode.pipe(
          Effect.mapError(() =>
            hostOpsError("process", `${spec.command} did not exit normally`)
          )
        );
        return {
          command: spec.command,
          exitCode,
          stderr: "",
          stdout: "",
        };
      }
      const captured = yield* Effect.all(
        {
          exitCode: handle.exitCode.pipe(
            Effect.mapError(() =>
              hostOpsError("process", `${spec.command} did not exit normally`)
            )
          ),
          stderr: readStream(handle.stderr, "stderr"),
          stdout: readStream(handle.stdout, "stdout"),
        },
        { concurrency: "unbounded" }
      );
      return {
        command: spec.command,
        exitCode: captured.exitCode,
        stderr: captured.stderr,
        stdout: captured.stdout,
      };
    })
  );

export const HostExecLive: Layer.Layer<HostExec, never, ChildProcessSpawner> =
  Layer.effect(
    HostExec,
    Effect.gen(function* hostExecLiveProgram() {
      const spawner = yield* ChildProcessSpawner;
      return HostExec.of({
        hasBinary: (name) =>
          executeCommand(spawner, {
            args: ["-c", 'command -v "$1" >/dev/null 2>&1', "--", name],
            command: "sh",
            timeoutMs: 10_000,
          }).pipe(
            Effect.map((result) => result.exitCode === 0),
            Effect.orElseSucceed(() => false)
          ),
        run: (spec) =>
          Effect.gen(function* runHostCommandProgram() {
            const timeoutMs = spec.timeoutMs ?? DEFAULT_TIMEOUT_MS;
            const outcome = yield* Effect.timeoutOption(
              executeCommand(spawner, spec),
              Duration.millis(timeoutMs)
            );
            if (outcome._tag === "None") {
              return yield* hostOpsError(
                "process",
                `${spec.command} timed out after ${timeoutMs} ms`
              );
            }
            return outcome.value;
          }),
      });
    })
  );

export const expectHostSuccess = (
  result: HostCommandResult,
  label?: string
): Effect.Effect<HostCommandResult, HostOpsError> =>
  result.exitCode === 0
    ? Effect.succeed(result)
    : Effect.fail(
        hostOpsError(
          "process",
          `${label ?? result.command} exited with code ${result.exitCode}${
            result.stderr.trim().length > 0 ? `: ${result.stderr.trim()}` : ""
          }`
        )
      );
