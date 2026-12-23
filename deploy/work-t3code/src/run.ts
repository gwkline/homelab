import path from "node:path";

import { ByteSize, Console, Effect, FileSystem } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { MigrationConfig, MigrationMode } from "./config.ts";
import { encodeReceipt } from "./decode.ts";
import type { Receipt } from "./decode.ts";
import { migrationError } from "./errors.ts";
import type { MigrationError } from "./errors.ts";
import { mounted } from "./mounted.ts";
import { pathWithoutDotSegments } from "./paths.ts";
import { runRsync } from "./tools.ts";
import { validate } from "./validate.ts";
import type { ValidateOptions } from "./validate.ts";
import { noWriters } from "./writers.ts";

export interface RunOptions extends ValidateOptions {
  readonly validate?: typeof validate;
  readonly mounted?: typeof mounted;
  readonly noWriters?: typeof noWriters;
  readonly rsync?: typeof runRsync;
  readonly procPath?: string;
}

const isRcopyRetry = (mode: MigrationMode, code: number): boolean =>
  mode === "precopy" && code === 24;

// One mode of the procedure: validate, audit, copy, then prove the copy. The
// pre-copy may race a writer and never deletes; final deletes into a retained
// audit directory, never the source; verify is a checksum dry run whose empty
// log is the evidence that the final copy has nothing left to explain.
export const run = (
  config: MigrationConfig,
  mode: MigrationMode,
  audit: string,
  options: RunOptions = {}
): Effect.Effect<
  void,
  MigrationError,
  FileSystem.FileSystem | ChildProcessSpawner
> =>
  Effect.gen(function* migrate() {
    const fs = yield* FileSystem.FileSystem;
    const validateStep = options.validate ?? validate;
    const mountedStep = options.mounted ?? mounted;
    const noWritersStep = options.noWriters ?? noWriters;
    const rsyncStep = options.rsync ?? runRsync;

    yield* validateStep(config, options);
    yield* fs
      .makeDirectory(audit, { mode: 0o700, recursive: true })
      .pipe(
        Effect.mapError(() =>
          migrationError("io", "cannot prepare the audit directory")
        )
      );
    // A failed retry must not leave an old success receipt for this mode.
    yield* fs
      .remove(path.join(audit, `${mode}.json`), { force: true })
      .pipe(
        Effect.mapError(() =>
          migrationError("io", "cannot remove the old receipt")
        )
      );
    if (mode !== "precopy") {
      yield* noWritersStep(config, options.procPath ?? "/proc");
    }

    for (const [index, volume] of config.volumes.entries()) {
      // Re-check before each potentially long transfer.
      yield* mountedStep(config, options);
      const destination = pathWithoutDotSegments(volume.destination);
      if (mode !== "verify") {
        yield* fs
          .makeDirectory(destination, { recursive: true })
          .pipe(
            Effect.mapError(() =>
              migrationError("io", "cannot create the destination")
            )
          );
      }

      const args = ["-aHAXS", "--numeric-ids", "--itemize-changes"];
      if (mode === "final") {
        // Old versions and stale precopy files are retained outside the active
        // destination. --delete only affects this explicitly new copy.
        args.push(
          "--checksum",
          "--delete",
          "--backup",
          `--backup-dir=${path.join(audit, `retained-precopy-${index}`)}`
        );
      } else if (mode === "verify") {
        args.push("--checksum", "--dry-run", "--delete");
      }
      args.push(
        `${volume.source.replace(/\/+$/u, "")}/`,
        destination.endsWith("/") ? destination : `${destination}/`
      );

      const log = path.join(audit, `${mode}-${index}.log`);
      const code = yield* rsyncStep(args, log);
      if (code !== 0 && !isRcopyRetry(mode, code)) {
        return yield* migrationError(
          "rsync",
          `rsync ${mode} failed (${code}); inspect private log`
        );
      }
      if (mode === "verify") {
        const info = yield* fs
          .stat(log)
          .pipe(
            Effect.mapError(() =>
              migrationError("io", "cannot inspect the verification log")
            )
          );
        if (ByteSize.toBigInt(info.size) > 0n) {
          return yield* migrationError(
            "verify",
            "checksum/metadata dry run has unexplained differences"
          );
        }
      }
      yield* mountedStep(config, options);
    }

    if (mode !== "precopy") {
      yield* noWritersStep(config, options.procPath ?? "/proc");
    }

    const receipt: Receipt = {
      final_verification_required: mode !== "verify",
      mode,
      ok: true,
      verified_uuid: config.uuid,
      volumes: config.volumes.length,
    };
    const text = yield* encodeReceipt(receipt);
    yield* fs
      .writeFileString(path.join(audit, `${mode}.json`), `${text}\n`)
      .pipe(
        Effect.mapError(() => migrationError("io", "cannot write the receipt"))
      );
    yield* Console.log(
      `${mode}: ${config.volumes.length} volumes; mount verified`
    );
  });
