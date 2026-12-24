import { Effect, FileSystem, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { migrationError } from "./errors.ts";
import type { MigrationError } from "./errors.ts";

// The two external commands the procedure depends on. They are seams so the
// tests can answer for findmnt and rsync without a real SSD or a live writer,
// exactly as the old test patched subprocess.check_output and subprocess.run.
export interface ToolOptions {
  readonly findmntUuid?: (
    mount: string
  ) => Effect.Effect<string, MigrationError>;
}

export const findmntUuid = (
  mount: string
): Effect.Effect<string, MigrationError, ChildProcessSpawner> =>
  Effect.gen(function* readMountUuid() {
    const spawner = yield* ChildProcessSpawner;
    const { code, output } = yield* Effect.scoped(
      Effect.gen(function* readFindmnt() {
        const handle = yield* spawner.spawn(
          ChildProcess.make(
            "findmnt",
            ["-n", "-o", "UUID", "--mountpoint", mount],
            {
              stderr: "inherit",
            }
          )
        );
        return yield* Effect.all(
          {
            code: handle.exitCode,
            output: Stream.mkString(Stream.decodeText(handle.stdout)),
          },
          { concurrency: "unbounded" }
        );
      })
    ).pipe(
      Effect.mapError(() =>
        migrationError("mount", "cannot read the filesystem UUID")
      )
    );
    if (code !== 0) {
      return yield* migrationError("mount", "cannot read the filesystem UUID");
    }
    return output.trim();
  });

// rsync's stdout and stderr share one log, as they did when Python passed the
// same file object for both. The stream is drained concurrently with the exit
// wait so a chatty transfer cannot block before its exit status is available.
export const runRsync = (
  args: readonly string[],
  log: string
): Effect.Effect<
  number,
  MigrationError,
  FileSystem.FileSystem | ChildProcessSpawner
> =>
  Effect.gen(function* copy() {
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner;
    const result = yield* Effect.scoped(
      Effect.gen(function* copyScoped() {
        const handle = yield* spawner
          .spawn(ChildProcess.make("rsync", args))
          .pipe(
            Effect.mapError(() => migrationError("rsync", "cannot start rsync"))
          );
        return yield* Effect.all(
          {
            exitCode: handle.exitCode,
            logged: Stream.run(handle.all, fs.sink(log)),
          },
          { concurrency: "unbounded" }
        ).pipe(
          Effect.mapError(() =>
            migrationError("rsync", "cannot record the rsync result")
          )
        );
      })
    );
    return result.exitCode;
  });
