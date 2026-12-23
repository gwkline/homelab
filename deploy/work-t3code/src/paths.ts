import path from "node:path";

import { Effect, Option } from "effect";
import type { FileSystem } from "effect";

import { migrationError } from "./errors.ts";
import type { MigrationError } from "./errors.ts";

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

export const pathWithoutDotSegments = (input: string): string => {
  const parts = input
    .split(path.sep)
    .filter((part) => part !== "" && part !== ".");
  return path.isAbsolute(input)
    ? `${path.sep}${parts.join(path.sep)}`
    : parts.join(path.sep) || ".";
};

// Python's Path.resolve() with its default strict=False follows symlinks in
// the part of the path that exists and leaves the rest to be appended. Node's
// realpath requires the whole path to exist, so walk components and follow
// each link explicitly, applying ".." only after following a link. Bound the
// number of links as the kernel does when it opens the original path.
export const resolveNonStrict = (
  fs: FileSystem.FileSystem,
  input: string
): Effect.Effect<string, MigrationError> =>
  Effect.gen(function* resolveComponents() {
    const absolute = path.isAbsolute(input)
      ? input
      : `${process.cwd()}${path.sep}${input}`;
    let resolved = path.parse(absolute).root;
    const queue = absolute.split(path.sep).filter((part) => part.length > 0);
    let links = 0;
    while (queue.length > 0) {
      const part = queue.shift();
      if (part === undefined) {
        break;
      }
      if (part === ".") {
        continue;
      }
      if (part === "..") {
        resolved = path.dirname(resolved);
        continue;
      }
      const next = path.join(resolved, part);
      const info = yield* lstatOption(fs, next);
      if (Option.isNone(info)) {
        resolved = next;
        continue;
      }
      const { value } = info;
      if (value.type === "SymbolicLink") {
        links += 1;
        if (links > 40) {
          return yield* migrationError("path", `symlink loop at ${next}`);
        }
        const target = yield* fs
          .readLink(next)
          .pipe(
            Effect.mapError(() =>
              migrationError("io", `cannot read the link ${next}`)
            )
          );
        const targetParts = target
          .split(path.sep)
          .filter((segment) => segment.length > 0);
        if (path.isAbsolute(target)) {
          resolved = path.parse(target).root;
        }
        queue.unshift(...targetParts);
        continue;
      }
      resolved = next;
    }
    return resolved;
  });

// Python's is_relative_to is a lexical containment test on already-resolved
// paths, which is exactly what path.relative answers without following links
// a second time.
export const isWithin = (child: string, parent: string): boolean => {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
};
