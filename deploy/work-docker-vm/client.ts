import { Effect, FileSystem } from "effect";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { hostError } from "./error.ts";
import { command } from "./host.ts";

export const clientRoot = (home: string | undefined) =>
  home === undefined
    ? Effect.fail(hostError("HOME: parameter not set"))
    : Effect.succeed(`${home}/.t3/tools/work-desktop-vm`);

export const requireReadable = Effect.fnUntraced(function* requireReadable(
  paths: readonly string[],
  message: string
) {
  const fs = yield* FileSystem.FileSystem;
  yield* Effect.forEach(
    paths,
    (path) =>
      fs
        .access(path, { readable: true })
        .pipe(Effect.mapError(() => hostError(message))),
    { discard: true }
  );
});

export const runClient = Effect.fnUntraced(function* runClient(
  binary: string,
  args: readonly string[],
  env?: Record<string, string>
) {
  const spawner = yield* ChildProcessSpawner;
  return yield* spawner.exitCode(
    command(binary, args, { detached: false, env })
  );
});
