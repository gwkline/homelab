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

// Python's Path.resolve() with its default strict=False follows symlinks in
// the part of the path that exists and leaves the rest to be appended. Node's
// realpath requires the whole path to exist, so walk components and follow
// each link explicitly. The visited set turns a link cycle into a refusal
// instead of an unbounded walk.
export const resolveNonStrict = (
  fs: FileSystem.FileSystem,
  input: string
): Effect.Effect<string, MigrationError> => {
  const absolute = path.resolve(input);
  const { root } = path.parse(absolute);
  const parts = absolute.split(path.sep).filter((part) => part.length > 0);
  const visited = new Set<string>();
  let resolved = root;
  const queue = [...parts];

  return Effect.gen(function* resolveComponents() {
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
        return path.resolve(next, ...queue);
      }
      const { value } = info;
      if (value.type === "SymbolicLink") {
        if (visited.has(next)) {
          return yield* migrationError("path", `symlink loop at ${next}`);
        }
        visited.add(next);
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
};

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
