// The live layer against real child processes: fake git, kubectl and gh
// executables on PATH, real argv, real environment, real pipes. The command
// surface is exactly what the deployment has admitted, so the tests drive
// those names rather than an arbitrary binary.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ProcessError } from "@homelab/process/errors";
import { ProcessLive } from "@homelab/process/live";
import { Process, expectSuccess } from "@homelab/process/process";
import { Cause, Effect, Exit, Layer } from "effect";
import { assert } from "vitest";

const LiveProcess = ProcessLive.pipe(Layer.provide(NodeServices.layer));

const makeBin = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), "homelab-process-"));
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  return bin;
};

const writeExecutable = (bin: string, name: string, body: string): void => {
  const file = path.join(bin, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  chmodSync(file, 0o755);
};

const pathWith = (bin: string): string => `${bin}:/usr/bin:/bin`;

const firstError = <A>(
  effect: Effect.Effect<A, ProcessError>
): Effect.Effect<ProcessError> =>
  Effect.flatMap(Effect.exit(effect), (result) => {
    if (Exit.isSuccess(result)) {
      return Effect.die(new Error("expected a failure"));
    }
    const error = Cause.squash(result.cause);
    return error instanceof ProcessError
      ? Effect.succeed(error)
      : Effect.die(new Error("expected a typed ProcessError"));
  });

it.live("a command returns its exit code and both streams", () =>
  Effect.gen(function* () {
    const bin = makeBin();
    writeExecutable(
      bin,
      "git",
      "printf 'out:%s\\n' \"$*\"; printf 'err:%s\\n' \"$*\" >&2"
    );
    const process = yield* Effect.provide(Process, LiveProcess);
    const result = yield* process.run({
      command: "git",
      args: ["status", "--short"],
      env: { PATH: pathWith(bin) },
    });
    assert.equal(result.exitCode, 0);
    assert.include(result.stdout, "out:status --short");
    assert.include(result.stderr, "err:status --short");
  })
);

it.live("cwd and stdin reach the child", () =>
  Effect.gen(function* () {
    const bin = makeBin();
    writeExecutable(bin, "git", "pwd; cat");
    const process = yield* Effect.provide(Process, LiveProcess);
    const result = yield* process.run({
      command: "git",
      args: [],
      cwd: bin,
      stdin: "hello from stdin",
      env: { PATH: pathWith(bin) },
    });
    assert.include(result.stdout, bin);
    assert.include(result.stdout, "hello from stdin");
  })
);

it.live("a non-zero exit is a result until the caller asks for success", () =>
  Effect.gen(function* () {
    const bin = makeBin();
    writeExecutable(bin, "kubectl", "printf 'denied' >&2; exit 7");
    const process = yield* Effect.provide(Process, LiveProcess);
    const result = yield* process.run({
      command: "kubectl",
      args: ["get", "pods"],
      env: { PATH: pathWith(bin) },
    });
    assert.equal(result.exitCode, 7);
    assert.equal(result.stderr, "denied");
    const error = yield* firstError(expectSuccess(result));
    assert.equal(error.kind, "exit");
    assert.include(error.message, "7");
  })
);

it.live("a slow command is a timeout and not an exit", () =>
  Effect.gen(function* () {
    const bin = makeBin();
    writeExecutable(bin, "gh", "sleep 5");
    const process = yield* Effect.provide(Process, LiveProcess);
    const error = yield* firstError(
      process.run({
        command: "gh",
        args: ["api", "user"],
        env: { PATH: pathWith(bin) },
        timeoutMs: 100,
      })
    );
    assert.equal(error.kind, "timeout");
  })
);

it.live("a secret in argv is refused before the child starts", () =>
  Effect.gen(function* () {
    const bin = makeBin();
    const marker = path.join(bin, "ran");
    writeExecutable(bin, "git", `printf ran > '${marker}'`);
    const process = yield* Effect.provide(Process, LiveProcess);
    const error = yield* firstError(
      process.run({
        command: "git",
        args: ["--header", "Authorization: s3cr3t-value"],
        env: { PATH: pathWith(bin) },
        secrets: { GIT_TOKEN: "s3cr3t-value" },
      })
    );
    assert.equal(error.kind, "secret");
    assert.include(error.message, "GIT_TOKEN");
    assert.isFalse(existsSync(marker));
  })
);

it.live("a secret travels through the environment, never argv", () =>
  Effect.gen(function* () {
    const bin = makeBin();
    writeExecutable(
      bin,
      "git",
      "printf 'argv:%s\\n' \"$*\"; printf '%s' \"$TOKEN\""
    );
    const process = yield* Effect.provide(Process, LiveProcess);
    const result = yield* process.run({
      command: "git",
      args: ["fetch"],
      env: { PATH: pathWith(bin) },
      secrets: { TOKEN: "s3cr3t-value" },
    });
    assert.equal(result.stdout.endsWith("s3cr3t-value"), true);
    assert.notInclude(result.stdout, "argv:fetch s3cr3t-value");
  })
);

it.live("output past the cap is an error, never a truncation", () =>
  Effect.gen(function* () {
    const bin = makeBin();
    writeExecutable(
      bin,
      "git",
      "awk 'BEGIN { for (i = 0; i < 200; i++) printf \"x\" }'"
    );
    const process = yield* Effect.provide(Process, LiveProcess);
    const error = yield* firstError(
      process.run({
        command: "git",
        args: ["log"],
        env: { PATH: pathWith(bin) },
        maxOutputBytes: 64,
      })
    );
    assert.equal(error.kind, "output");
  })
);

it.live("a command that cannot start is a spawn error", () =>
  Effect.gen(function* () {
    const bin = makeBin();
    const process = yield* Effect.provide(Process, LiveProcess);
    const error = yield* firstError(
      process.run({
        command: "git",
        args: [],
        env: { PATH: bin },
      })
    );
    assert.equal(error.kind, "spawn");
  })
);
