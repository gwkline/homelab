import { Effect, FileSystem, Path } from "effect";
import type { Option } from "effect";

import type { SkillsError } from "./errors.ts";
import { skillsError } from "./errors.ts";

const notFound = (reason: unknown): boolean =>
  typeof reason === "object" &&
  reason !== null &&
  "_tag" in reason &&
  reason._tag === "NotFound";

export const isMissing = (error: { readonly reason?: unknown }): boolean =>
  notFound(error.reason);

const ioFailure = (action: string, path: string): SkillsError =>
  skillsError("io", `${action}: ${path}`);

export const entryExists = (
  path: string
): Effect.Effect<boolean, SkillsError, FileSystem.FileSystem> =>
  Effect.gen(function* fsUtils1() {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs
      .exists(path)
      .pipe(Effect.mapError(() => ioFailure("cannot check", path)));
  });

export const isDirectory = (
  path: string
): Effect.Effect<boolean, SkillsError, FileSystem.FileSystem> =>
  Effect.gen(function* fsUtils2() {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.stat(path).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.catchIf(
        (error) => isMissing(error),
        () => Effect.succeed(false)
      ),
      Effect.mapError(() => ioFailure("cannot stat", path))
    );
  });

export const lstatOption = (
  path: string
): Effect.Effect<
  Option.Option<FileSystem.File.Info>,
  SkillsError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* fsUtils3() {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.lstat(path).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => isMissing(error),
        () => Effect.succeedNone
      ),
      Effect.mapError(() => ioFailure("cannot inspect", path))
    );
  });

interface Walked {
  readonly name: string;
  readonly path: string;
  readonly type: FileSystem.File.Type;
}

const walk = (
  makePath: Path.Path,
  dir: string
): Effect.Effect<readonly Walked[], SkillsError, FileSystem.FileSystem> =>
  Effect.gen(function* fsUtils4() {
    const fs = yield* FileSystem.FileSystem;
    const entries = yield* fs
      .readDirectoryEntries(dir)
      .pipe(Effect.mapError(() => ioFailure("cannot list", dir)));
    const out: Walked[] = [];
    for (const entry of entries) {
      const child = makePath.join(dir, entry.name);
      if (entry.type === "Directory") {
        out.push(...(yield* walk(makePath, child)));
      } else {
        out.push({ name: entry.name, path: child, type: entry.type });
      }
    }
    return out;
  });

// Every directory is visited, so the marker and stale-link sweeps see the
// same tree the shell `find` did. Names are sorted for a reproducible first
// hit and a reproducible removal order.
export const walkEntries = (
  root: string
): Effect.Effect<
  readonly Walked[],
  SkillsError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* fsUtils5() {
    const path = yield* Path.Path;
    const entries = yield* walk(path, root);
    return [...entries].toSorted((left, right) =>
      left.path < right.path ? -1 : 1
    );
  });

export const walkFiles = (
  root: string
): Effect.Effect<
  readonly string[],
  SkillsError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* fsUtils6() {
    const entries = yield* walkEntries(root);
    return entries
      .filter((entry) => entry.type === "File")
      .map((entry) => entry.path);
  });

export const skillMarkdownFiles = (
  root: string
): Effect.Effect<
  readonly string[],
  SkillsError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* fsUtils7() {
    const files = yield* walkFiles(root);
    return files.filter((file) => file.endsWith("/SKILL.md"));
  });
