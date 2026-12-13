import { Effect, FileSystem, Path } from "effect";

import type { PersonalSkillsError } from "./errors.ts";
import { personalSkillsError } from "./errors.ts";

const ioFailure = (action: string, path: string): PersonalSkillsError =>
  personalSkillsError("io", `${action}: ${path}`);

const notFound = (reason: unknown): boolean =>
  typeof reason === "object" &&
  reason !== null &&
  "_tag" in reason &&
  reason._tag === "NotFound";

export const isMissing = (error: { readonly reason?: unknown }): boolean =>
  notFound(error.reason);

export const entryExists = (
  path: string
): Effect.Effect<boolean, PersonalSkillsError, FileSystem.FileSystem> =>
  Effect.gen(function* fsUtils1() {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs
      .exists(path)
      .pipe(Effect.mapError(() => ioFailure("cannot check", path)));
  });

export const isDirectory = (
  path: string
): Effect.Effect<boolean, PersonalSkillsError, FileSystem.FileSystem> =>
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

export const isFile = (
  path: string
): Effect.Effect<boolean, PersonalSkillsError, FileSystem.FileSystem> =>
  Effect.gen(function* fsUtils3() {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.stat(path).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.catchIf(
        (error) => isMissing(error),
        () => Effect.succeed(false)
      ),
      Effect.mapError(() => ioFailure("cannot stat", path))
    );
  });

interface Walked {
  readonly path: string;
  readonly type: FileSystem.File.Type;
}

const walk = (
  makePath: Path.Path,
  dir: string
): Effect.Effect<
  readonly Walked[],
  PersonalSkillsError,
  FileSystem.FileSystem
> =>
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
        out.push({ path: child, type: entry.type });
      }
    }
    return out;
  });

export const walkEntries = (
  root: string
): Effect.Effect<
  readonly Walked[],
  PersonalSkillsError,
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
  PersonalSkillsError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* fsUtils6a() {
    const entries = yield* walkEntries(root);
    return entries
      .filter((entry) => entry.type === "File")
      .map((entry) => entry.path);
  });

// The review gate compares every file against the manifest, so the paths are
// relative to the skill root exactly as the shell `find | sed` produced them.
export const relativeFiles = (
  root: string
): Effect.Effect<
  readonly string[],
  PersonalSkillsError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* fsUtils6() {
    const path = yield* Path.Path;
    const entries = yield* walkEntries(root);
    return entries
      .filter((entry) => entry.type === "File")
      .map((entry) => path.relative(root, entry.path));
  });

// `cp -a src/. dst/`: copy the *contents* of src into the already-created
// dst, recursively, instead of nesting src's basename inside it.
export const copyTree = (
  from: string,
  to: string
): Effect.Effect<
  void,
  PersonalSkillsError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* fsUtils7() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entries = yield* fs
      .readDirectoryEntries(from)
      .pipe(Effect.mapError(() => ioFailure("cannot list", from)));
    for (const entry of entries) {
      yield* fs
        .copy(path.join(from, entry.name), path.join(to, entry.name), {
          overwrite: true,
          preserveTimestamps: true,
        })
        .pipe(
          Effect.mapError(() =>
            ioFailure("cannot copy", path.join(from, entry.name))
          )
        );
    }
  });
