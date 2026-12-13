import path from "node:path";

import { Effect, FileSystem, PlatformError } from "effect";

import type { WriterConfig } from "./config.ts";
import { isMigrationError, migrationError } from "./errors.ts";
import type { MigrationError } from "./errors.ts";
import { resolveNonStrict } from "./paths.ts";

export interface NoWritersOptions {
  // A test can make reads fail to prove that an unreadable process is not
  // silently treated as evidence of no writer.
  readonly readText?: (target: string) => Effect.Effect<string, MigrationError>;
}

const splitLines = (text: string): readonly string[] => {
  const lines = text.split(/\r?\n/u);
  return lines.at(-1) === "" ? lines.slice(0, -1) : lines;
};

const readText = (
  fs: FileSystem.FileSystem,
  options: NoWritersOptions,
  target: string
): Effect.Effect<string, MigrationError | PlatformError.PlatformError> =>
  options.readText === undefined
    ? fs.readFileString(target)
    : options.readText(target);

// A surviving container with an RW bind of either old PVC is a blocker even
// when it happens to hold no writable descriptor at the instant of checking.
// Zombies have no open files or mount namespace; a live process whose procfs
// is unreadable is a failure, never evidence of absence.
const inspectProcess = (
  fs: FileSystem.FileSystem,
  proc: string,
  name: string,
  sources: readonly string[],
  options: NoWritersOptions
): Effect.Effect<
  void,
  MigrationError | PlatformError.PlatformError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* inspect() {
    const base = path.join(proc, name);
    // Linux can return EINVAL for a zombie's mountinfo, so state decides
    // before the rest of its procfs is read.
    const stat = yield* readText(fs, options, path.join(base, "stat"));
    const close = stat.lastIndexOf(")");
    if (close === -1) {
      return yield* migrationError("proc", `cannot parse the state of ${name}`);
    }
    const [state] = stat
      .slice(close + 1)
      .trim()
      .split(/\s+/u);
    if (state === "Z") {
      return;
    }

    const mountinfo = yield* readText(
      fs,
      options,
      path.join(base, "mountinfo")
    );
    for (const line of splitLines(mountinfo)) {
      const fields = line.trim().split(/\s+/u);
      if (fields.length < 6) {
        return yield* migrationError(
          "proc",
          `cannot parse the mount table of ${name}`
        );
      }
      const mountPoint = fields.at(3) ?? "";
      const mountOptions = fields.at(5) ?? "";
      if (
        sources.some(
          (source) => mountPoint.includes(source) || line.includes(source)
        ) &&
        mountOptions.split(",").includes("rw")
      ) {
        return yield* migrationError(
          "writers",
          "source still mounted writable by a process"
        );
      }
    }

    const fdDir = path.join(base, "fd");
    const descriptors = yield* fs.readDirectory(fdDir);
    for (const descriptor of descriptors) {
      const target = yield* fs.readLink(path.join(fdDir, descriptor));
      if (
        sources.some(
          (source) => target === source || target.startsWith(`${source}/`)
        )
      ) {
        const info = yield* readText(
          fs,
          options,
          path.join(base, "fdinfo", descriptor)
        );
        const flagsLine = splitLines(info).find((row) =>
          row.startsWith("flags:")
        );
        const flags = Number.parseInt(flagsLine?.split(/\s+/u)[1] ?? "", 8);
        if (Number.isNaN(flags)) {
          return yield* migrationError(
            "proc",
            `cannot read the flags of ${name}`
          );
        }
        // The access mode is the low two bits of the descriptor flags.
        if (flags % 4 !== 0) {
          return yield* migrationError(
            "writers",
            "source still has a writable descriptor"
          );
        }
      }
    }
  });

// A process that exits between listing /proc and reading it has no writers
// left to find. Linux can report that as ENOENT or ESRCH; both mean gone.
const isGone = (
  error: MigrationError | PlatformError.PlatformError
): boolean => {
  if (!PlatformError.isPlatformError(error)) {
    return false;
  }
  const { reason } = error;
  if (reason._tag === "NotFound") {
    return true;
  }
  const { cause } = reason;
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    cause.code === "ESRCH"
  );
};

export const noWriters = (
  config: WriterConfig,
  proc = "/proc",
  options: NoWritersOptions = {}
): Effect.Effect<void, MigrationError, FileSystem.FileSystem> =>
  Effect.gen(function* checkWriters() {
    const fs = yield* FileSystem.FileSystem;
    const sources: string[] = [];
    for (const volume of config.volumes) {
      sources.push(yield* resolveNonStrict(fs, volume.source));
    }
    const entries = yield* fs
      .readDirectory(proc)
      .pipe(
        Effect.mapError(() =>
          migrationError("proc", "cannot read the process table")
        )
      );
    for (const name of entries) {
      if (!/^\d+$/u.test(name)) {
        continue;
      }
      yield* inspectProcess(fs, proc, name, sources, options).pipe(
        Effect.catchIf(isGone, () => Effect.void),
        Effect.mapError((error) =>
          isMigrationError(error)
            ? error
            : migrationError("proc", `cannot inspect process ${name}`)
        )
      );
    }
  });
