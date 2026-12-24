import { realpathSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { runMain } from "@effect/platform-node/NodeRuntime";
import { Console, Effect, Layer, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { HostError } from "./error.ts";
import { hostError } from "./error.ts";

export const hostLayer = Layer.provideMerge(
  NodeChildProcessSpawner.layer,
  Layer.merge(NodeFileSystem.layer, NodePath.layer)
);

export const syscall = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    catch: (cause) => hostError("host operation failed", cause),
    try: run,
  });

export const command = (
  binary: string,
  args: readonly string[],
  options?: ChildProcess.CommandOptions
) =>
  ChildProcess.make(binary, args, {
    extendEnv: true,
    stderr: "inherit",
    stdin: "inherit",
    stdout: "inherit",
    ...options,
  });

export const run = Effect.fnUntraced(function* run(
  binary: string,
  args: readonly string[],
  options?: ChildProcess.CommandOptions
) {
  const spawner = yield* ChildProcessSpawner;
  const code = yield* spawner.exitCode(command(binary, args, options));
  if (code !== 0) {
    return yield* Effect.fail(
      hostError(`${binary} exited with status ${code}`)
    );
  }
}, Effect.asVoid);

export const output = Effect.fnUntraced(function* output(
  binary: string,
  args: readonly string[]
) {
  const spawner = yield* ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* capture() {
      const child = yield* spawner.spawn(
        command(binary, args, { stdout: "pipe" })
      );
      const text = yield* Stream.mkString(Stream.decodeText(child.stdout));
      const code = yield* child.exitCode;
      if (code !== 0) {
        return yield* Effect.fail(
          hostError(`${binary} exited with status ${code}`)
        );
      }
      return text.trim();
    })
  );
});

export const freeBytes = Effect.fnUntraced(function* freeBytes(file: string) {
  const text = yield* output("/usr/bin/stat", [
    "-f",
    "--format=%a:%S",
    "--",
    file,
  ]);
  const [available, fragment] = text.split(":");
  if (
    !(
      available &&
      fragment &&
      /^\d+$/u.test(available) &&
      /^[1-9]\d*$/u.test(fragment)
    )
  ) {
    return yield* Effect.fail(hostError("filesystem headroom unavailable"));
  }
  return Number(available) * Number(fragment);
});

export const absent = (file: string) =>
  Effect.tryPromise({
    catch: (cause) => hostError("cannot check path identity", cause),
    try: () => lstat(file),
  }).pipe(
    Effect.matchEffect({
      onFailure: ({ cause }) =>
        cause instanceof Error && "code" in cause && cause.code === "ENOENT"
          ? Effect.succeed(true)
          : Effect.fail(hostError("cannot check path identity", cause)),
      onSuccess: () => Effect.succeed(false),
    })
  );

export const main = (
  url: string,
  program: Effect.Effect<unknown, unknown, Layer.Success<typeof hostLayer>>
) => {
  const [, entry] = process.argv;
  // Node 24.0 and 24.1 do not expose import.meta.main.
  if (entry && pathToFileURL(realpathSync(entry)).href === url) {
    runMain(
      program.pipe(
        Effect.provide(hostLayer),
        Effect.matchEffect({
          onFailure: (error) =>
            Console.error(
              error instanceof Error ? error.message : String(error)
            ).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  process.exitCode = 1;
                })
              )
            ),
          onSuccess: Effect.succeed,
        })
      )
    );
  }
};

export const clientMain = (
  url: string,
  program: Effect.Effect<number, unknown, Layer.Success<typeof hostLayer>>
) =>
  main(
    url,
    program.pipe(
      Effect.tap((code) =>
        Effect.sync(() => {
          process.exitCode = code;
        })
      )
    )
  );

export const ancestors = function* ancestors(file: string) {
  let current = path.dirname(file);
  while (current !== path.dirname(current)) {
    yield current;
    current = path.dirname(current);
  }
  yield current;
};

// Resolve an existing prefix, allowing absent leaves but not broken symlinks.
export const resolveExistingPrefix = (
  file: string
): Effect.Effect<string, HostError> =>
  syscall(() => realpath(file)).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        absent(file).pipe(
          Effect.flatMap((missing) => {
            const parent = path.dirname(file);
            return missing && parent !== file
              ? Effect.map(resolveExistingPrefix(parent), (prefix) =>
                  path.join(prefix, path.basename(file))
                )
              : Effect.fail(error);
          })
        ),
      onSuccess: Effect.succeed,
    })
  );
