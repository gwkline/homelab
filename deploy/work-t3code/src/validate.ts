import { Effect, FileSystem, Option } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { MigrationConfig, MountConfig } from "./config.ts";
import { migrationError } from "./errors.ts";
import type { MigrationError } from "./errors.ts";
import { mounted } from "./mounted.ts";
import { isWithin, pathWithoutDotSegments, resolveNonStrict } from "./paths.ts";
import type { ToolOptions } from "./tools.ts";

export interface ValidateOptions extends ToolOptions {
  readonly mount?: (
    config: MountConfig
  ) => Effect.Effect<string, MigrationError>;
}

const lstatOption = (
  fs: FileSystem.FileSystem,
  target: string
): Effect.Effect<Option.Option<FileSystem.File.Info>, MigrationError> =>
  fs.lstat(target).pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeedNone
    ),
    Effect.mapError(() => migrationError("io", `cannot inspect ${target}`))
  );

const stat = (
  fs: FileSystem.FileSystem,
  target: string
): Effect.Effect<FileSystem.File.Info, MigrationError> =>
  fs
    .stat(target)
    .pipe(
      Effect.mapError(() => migrationError("io", `cannot inspect ${target}`))
    );

// The safety envelope around the copy. Every destination must stay inside the
// verified mount, no two destinations may overlap, and the source must remain
// outside the mount so the old copy is never written to. Symlinks are resolved
// before containment is judged, or a link could redirect the copy elsewhere.
export const validate = (
  config: MigrationConfig,
  options: ValidateOptions = {}
): Effect.Effect<
  string,
  MigrationError,
  FileSystem.FileSystem | ChildProcessSpawner
> =>
  Effect.gen(function* checkVolumes() {
    const fs = yield* FileSystem.FileSystem;
    const mount = yield* (options.mount ?? mounted)(config);
    const mountInfo = yield* stat(fs, mount);

    if (config.volumes.length !== 2) {
      return yield* migrationError(
        "config",
        "exactly two work volumes are required"
      );
    }

    const destinations: string[] = [];
    for (const volume of config.volumes) {
      const source = pathWithoutDotSegments(volume.source);
      const destination = pathWithoutDotSegments(volume.destination);

      const sourceInfo = yield* lstatOption(fs, source);
      if (Option.isNone(sourceInfo)) {
        return yield* migrationError(
          "source",
          "source must be an existing directory"
        );
      }
      const { value: sourceValue } = sourceInfo;
      if (sourceValue.type !== "Directory") {
        return yield* migrationError(
          "source",
          "source must be an existing directory"
        );
      }
      // Resolve parents as well: a symlink must not redirect writes elsewhere.
      if (isWithin(yield* resolveNonStrict(fs, source), mount)) {
        return yield* migrationError(
          "source",
          "source must remain on its original filesystem"
        );
      }

      const resolved = yield* resolveNonStrict(fs, destination);
      if (!isWithin(resolved, mount)) {
        return yield* migrationError(
          "destination",
          "destination escapes the verified mount"
        );
      }
      const destinationInfo = yield* lstatOption(fs, destination);
      if (
        (Option.isSome(destinationInfo) &&
          destinationInfo.value.type === "SymbolicLink") ||
        resolved === mount
      ) {
        return yield* migrationError("destination", "unsafe destination");
      }
      const destinationExists = yield* fs
        .exists(destination)
        .pipe(
          Effect.mapError(() =>
            migrationError("io", `cannot inspect ${destination}`)
          )
        );
      if (destinationExists) {
        const destinationStat = yield* stat(fs, destination);
        if (destinationStat.dev !== mountInfo.dev) {
          return yield* migrationError(
            "destination",
            "nested/fallback destination filesystem forbidden"
          );
        }
      }
      if (
        destinations.some(
          (other) => isWithin(resolved, other) || isWithin(other, resolved)
        )
      ) {
        return yield* migrationError(
          "destination",
          "overlapping destination volumes forbidden"
        );
      }
      destinations.push(resolved);
    }
    return mount;
  });
