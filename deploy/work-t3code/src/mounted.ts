import { Effect, FileSystem } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { MountConfig } from "./config.ts";
import { migrationError } from "./errors.ts";
import type { MigrationError } from "./errors.ts";
import { resolveNonStrict } from "./paths.ts";
import { findmntUuid } from "./tools.ts";
import type { ToolOptions } from "./tools.ts";

const stat = (
  fs: FileSystem.FileSystem,
  target: string
): Effect.Effect<FileSystem.File.Info, MigrationError> =>
  fs
    .stat(target)
    .pipe(
      Effect.mapError(() => migrationError("io", `cannot inspect ${target}`))
    );

// The mount is evidence, not an assumption: the UUID findmnt reports must be
// the configured one, and the mount must not be the root filesystem. Both
// refusals happen before any path is returned for use.
export const mounted = (
  config: MountConfig,
  // A caller may supply findmnt to answer without the service; the default is
  // the real command and therefore needs the spawner.
  options: ToolOptions = {}
): Effect.Effect<
  string,
  MigrationError,
  FileSystem.FileSystem | ChildProcessSpawner
> =>
  Effect.gen(function* checkMount() {
    const fs = yield* FileSystem.FileSystem;
    const uuid = yield* (options.findmntUuid ?? findmntUuid)(config.mount);
    if (config.uuid.length === 0 || uuid !== config.uuid) {
      return yield* migrationError(
        "mount",
        "expected filesystem is not mounted"
      );
    }
    const info = yield* stat(fs, config.mount);
    const rootInfo = yield* stat(fs, "/");
    if (info.dev === rootInfo.dev) {
      return yield* migrationError(
        "mount",
        "root filesystem fallback forbidden"
      );
    }
    return yield* resolveNonStrict(fs, config.mount);
  });
