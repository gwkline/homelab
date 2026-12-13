import path from "node:path";
import { DatabaseSync, backup } from "node:sqlite";

import {
  Data,
  Duration,
  Effect,
  FileSystem,
  Option,
  Result,
  Schedule,
  Schema,
} from "effect";

// A port of apps/t3code/agent-state.sh. The pod keeps each agent CLI's state
// under $HOME; this module mirrors those directories between the container's
// home and the data PVC. Saves must propagate deletions (a logout stays logged
// out), copy each file atomically, and copy SQLite databases through SQLite's
// backup API so a save taken mid-write is never torn.

export const AgentStateErrorKinds = Schema.Literals([
  "decode",
  "io",
  "lock",
  "sqlite",
]);
export type AgentStateErrorKind = typeof AgentStateErrorKinds.Type;

// `path` is the file or directory the failure is about, never its contents:
// credentials live in these trees and a message must not leak them.
export class AgentStateError extends Data.TaggedError("AgentStateError")<{
  readonly kind: AgentStateErrorKind;
  readonly path: string;
  readonly message: string;
}> {}

const error = (
  kind: AgentStateErrorKind,
  where: string,
  message: string
): AgentStateError => new AgentStateError({ kind, message, path: where });

const TargetSchema = Schema.Struct({
  home: Schema.NonEmptyString,
  stateDir: Schema.NonEmptyString,
});
export type AgentStateTarget = typeof TargetSchema.Type;

const SaveSchema = Schema.Struct({
  home: Schema.NonEmptyString,
  lockPath: Schema.optional(Schema.NonEmptyString),
  stateDir: Schema.NonEmptyString,
});
export type AgentStateSave = typeof SaveSchema.Type;

export interface AgentStateDirectory {
  readonly home: string;
  readonly state: string;
  // Excluded only at the mapped directory's top level: a nested "logs" is
  // real state, while the top-level one is a cache another process rewrites.
  readonly excluded: readonly string[];
}

// Logs, caches and repo clones stay container-local. Claude's projects/ and
// Codex's sessions/ are kept: they are the transcripts T3 Code threads resume
// from, and every deploy restarts the pod.
export const AGENT_STATE_DIRS: readonly AgentStateDirectory[] = [
  {
    excluded: ["shell-snapshots", "statsig", "todos", "logs", "debug", "cache"],
    home: ".claude",
    state: ".claude",
  },
  { excluded: ["log", "cache"], home: ".codex", state: ".codex" },
  {
    excluded: ["node_modules"],
    home: ".config/opencode",
    state: ".config/opencode",
  },
  {
    excluded: ["log", "repos", "snapshot", "bin"],
    home: ".local/share/opencode",
    state: "opencode/share",
  },
  { excluded: [], home: ".config/cursor", state: ".config/cursor" },
  { excluded: ["projects"], home: ".cursor", state: "cursor" },
];

export const DEFAULT_LOCK_PATH = "/tmp/agent-state.lock";

const DATABASE_SUFFIXES = [".db", ".sqlite"] as const;
const SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"] as const;

// chmod takes the permission and setuid bits; the file-type bits above them
// are not permissions.
const PERMISSION_MASK = 4095;

const isDatabaseName = (name: string): boolean =>
  DATABASE_SUFFIXES.some((suffix) => name.endsWith(suffix));

// rsync excludes every SQLite shape; the mirror pass must leave them for the
// backup pass, which removes stale sidecars when it rewrites a database.
const isSqliteArtifact = (name: string): boolean =>
  isDatabaseName(name) ||
  DATABASE_SUFFIXES.some((suffix) =>
    SIDECAR_SUFFIXES.some((sidecar) => name.endsWith(`${suffix}${sidecar}`))
  );

const io = <A, E extends { readonly message: string }>(
  effect: Effect.Effect<A, E>,
  where: string
): Effect.Effect<A, AgentStateError> =>
  Effect.mapError(effect, (cause) => error("io", where, cause.message));

const decodeTarget = (
  input: AgentStateTarget
): Effect.Effect<AgentStateTarget, AgentStateError> =>
  Schema.decodeEffect(TargetSchema)(input).pipe(
    Effect.mapError(() =>
      error("decode", "input", "the agent-state target is invalid")
    )
  );

const decodeSave = (
  input: AgentStateSave
): Effect.Effect<AgentStateSave, AgentStateError> =>
  Schema.decodeEffect(SaveSchema)(input).pipe(
    Effect.mapError(() =>
      error("decode", "input", "the agent-state save is invalid")
    )
  );

type EntryKind = "directory" | "file" | "symlink";

interface Entry {
  readonly path: string;
  readonly kind: EntryKind;
}

const entryKind = (
  type: FileSystem.File.Type | undefined
): EntryKind | undefined => {
  if (type === "Directory") {
    return "directory";
  }
  if (type === "File") {
    return "file";
  }
  if (type === "SymbolicLink") {
    return "symlink";
  }
  return undefined;
};

const lstatType = (
  fs: FileSystem.FileSystem,
  where: string
): Effect.Effect<FileSystem.File.Type | undefined> =>
  fs.lstat(where).pipe(
    Effect.map((info) => info.type),
    Effect.option,
    Effect.map(Option.getOrUndefined)
  );

const cleanup = (
  fs: FileSystem.FileSystem,
  where: string
): Effect.Effect<void> =>
  fs.remove(where, { force: true, recursive: true }).pipe(Effect.ignore);

const preserveTimes = (
  fs: FileSystem.FileSystem,
  where: string,
  info: FileSystem.File.Info
): Effect.Effect<void, AgentStateError> =>
  Option.isSome(info.atime) && Option.isSome(info.mtime)
    ? io(fs.utimes(where, info.atime.value, info.mtime.value), where)
    : Effect.void;

const isSourceDirectory = (
  fs: FileSystem.FileSystem,
  from: string
): Effect.Effect<boolean> =>
  fs.stat(from).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false)
  );

// Walks the kept part of a source tree. The walk skips the excluded names at
// the root only, and skips every SQLite shape because the backup pass owns
// those files.
const listEntries = (
  fs: FileSystem.FileSystem,
  root: string,
  excluded: ReadonlySet<string>
): Effect.Effect<readonly Entry[], AgentStateError> => {
  const entries: Entry[] = [];
  const walk = (
    dir: string,
    rel: string
  ): Effect.Effect<void, AgentStateError> =>
    Effect.gen(function* run() {
      const children = yield* io(fs.readDirectoryEntries(dir), dir);
      for (const child of children) {
        const childRel = rel === "" ? child.name : `${rel}/${child.name}`;
        if (rel === "" && excluded.has(child.name)) {
          continue;
        }
        if (isSqliteArtifact(child.name)) {
          continue;
        }
        const full = path.join(dir, child.name);
        const type =
          child.type === "Unknown"
            ? yield* io(fs.stat(full), full).pipe(
                Effect.map((info) => info.type),
                Effect.orElseSucceed(() => child.type)
              )
            : child.type;
        const kind = entryKind(type);
        if (kind === undefined) {
          continue;
        }
        entries.push({ kind, path: childRel });
        if (kind === "directory") {
          yield* walk(full, childRel);
        }
      }
    });
  return walk(root, "").pipe(Effect.as(entries));
};

const findDatabases = (
  fs: FileSystem.FileSystem,
  root: string,
  excluded: ReadonlySet<string>
): Effect.Effect<readonly string[], AgentStateError> => {
  const found: string[] = [];
  const walk = (
    dir: string,
    rel: string
  ): Effect.Effect<void, AgentStateError> =>
    Effect.gen(function* run() {
      const children = yield* io(fs.readDirectoryEntries(dir), dir);
      for (const child of children) {
        const childRel = rel === "" ? child.name : `${rel}/${child.name}`;
        if (rel === "" && excluded.has(child.name)) {
          continue;
        }
        const full = path.join(dir, child.name);
        if (child.type === "Directory") {
          yield* walk(full, childRel);
        } else if (isDatabaseName(child.name)) {
          found.push(childRel);
        }
      }
    });
  return walk(root, "").pipe(Effect.as(found));
};

const ensureDirectory = (
  fs: FileSystem.FileSystem,
  where: string
): Effect.Effect<void, AgentStateError> =>
  Effect.gen(function* run() {
    const existing = yield* lstatType(fs, where);
    if (existing !== undefined && existing !== "Directory") {
      yield* io(fs.remove(where, { force: true, recursive: true }), where);
    }
    yield* io(fs.makeDirectory(where, { recursive: true }), where);
  });

const copyRegularFile = (
  fs: FileSystem.FileSystem,
  from: string,
  to: string
): Effect.Effect<void, AgentStateError> =>
  Effect.gen(function* run() {
    const info = yield* io(fs.stat(from), from);
    const directory = path.dirname(to);
    yield* io(fs.makeDirectory(directory, { recursive: true }), directory);
    if ((yield* lstatType(fs, to)) === "Directory") {
      yield* io(fs.remove(to, { force: true, recursive: true }), to);
    }
    const temporary = yield* io(
      fs.makeTempFile({ directory, prefix: path.basename(to) }),
      directory
    );
    yield* Effect.ensuring(
      Effect.gen(function* replace() {
        yield* io(fs.copyFile(from, temporary), from);
        yield* io(fs.chmod(temporary, info.mode % PERMISSION_MASK), temporary);
        yield* preserveTimes(fs, temporary, info);
        yield* io(fs.rename(temporary, to), to);
      }),
      cleanup(fs, temporary)
    );
  });

const copySymbolicLink = (
  fs: FileSystem.FileSystem,
  from: string,
  to: string
): Effect.Effect<void, AgentStateError> =>
  Effect.gen(function* run() {
    const target = yield* io(fs.readLink(from), from);
    const directory = path.dirname(to);
    yield* io(fs.makeDirectory(directory, { recursive: true }), directory);
    yield* cleanup(fs, to);
    yield* io(fs.symlink(target, to), to);
  });

const copyEntry = (
  fs: FileSystem.FileSystem,
  from: string,
  to: string,
  kind: EntryKind
): Effect.Effect<void, AgentStateError> => {
  if (kind === "directory") {
    return ensureDirectory(fs, to);
  }
  if (kind === "file") {
    return copyRegularFile(fs, from, to);
  }
  return copySymbolicLink(fs, from, to);
};

// Removes everything under `root` that the source does not have, leaving the
// SQLite shapes to the backup pass. Excluded names are absent from `keep`, so
// they are removed here; that is how a cache or log copy older syncs left on
// the PVC stops surviving a save.
const prune = (
  fs: FileSystem.FileSystem,
  root: string,
  keep: ReadonlySet<string>
): Effect.Effect<void, AgentStateError> => {
  const walk = (
    dir: string,
    rel: string
  ): Effect.Effect<void, AgentStateError> =>
    Effect.gen(function* run() {
      const children = yield* io(fs.readDirectoryEntries(dir), dir);
      for (const child of children) {
        const childRel = rel === "" ? child.name : `${rel}/${child.name}`;
        const full = path.join(dir, child.name);
        if (isSqliteArtifact(child.name)) {
          continue;
        }
        if (!keep.has(childRel)) {
          yield* io(fs.remove(full, { force: true, recursive: true }), full);
        } else if (child.type === "Directory") {
          yield* walk(full, childRel);
        }
      }
    });
  return walk(root, "");
};

const removeSidecars = (
  fs: FileSystem.FileSystem,
  file: string
): Effect.Effect<void, AgentStateError> =>
  Effect.forEach(
    SIDECAR_SUFFIXES,
    (suffix) => {
      const sidecar = `${file}${suffix}`;
      return io(fs.remove(sidecar, { force: true }), sidecar);
    },
    { concurrency: 1, discard: true }
  );

const isNotADatabase = (cause: unknown): cause is Error =>
  cause instanceof Error && cause.message === "file is not a database";

// A file named like a database but holding something else is copied verbatim,
// so this message is an internal signal, not a user-facing failure.
const NOT_A_DATABASE = "the file is not a database";

const tryBackup = (
  from: string,
  to: string
): Effect.Effect<boolean, AgentStateError> =>
  Effect.tryPromise({
    catch: (cause) =>
      isNotADatabase(cause)
        ? error("sqlite", from, NOT_A_DATABASE)
        : error("sqlite", from, "cannot back up the database"),
    try: () => {
      const database = new DatabaseSync(from);
      return backup(database, to).finally(() => {
        database.close();
      });
    },
  }).pipe(
    Effect.as(true),
    Effect.catchIf(
      (failure) => failure.message === NOT_A_DATABASE,
      () => Effect.succeed(false)
    )
  );

// Writes the backup to a temporary name and renames it into place, so a reader
// sees either the previous database or the complete new one. A file merely
// named like a database is copied the same atomic way instead of being lost.
const copyDatabase = (
  fs: FileSystem.FileSystem,
  from: string,
  to: string
): Effect.Effect<void, AgentStateError> =>
  Effect.gen(function* run() {
    const directory = path.dirname(to);
    yield* io(fs.makeDirectory(directory, { recursive: true }), directory);
    const temporary = yield* io(
      fs.makeTempFile({ directory, prefix: path.basename(to) }),
      directory
    );
    yield* Effect.ensuring(
      Effect.gen(function* replace() {
        const backedUp = yield* tryBackup(from, temporary);
        if (!backedUp) {
          const info = yield* io(fs.stat(from), from);
          yield* removeSidecars(fs, temporary);
          yield* io(fs.copyFile(from, temporary), from);
          yield* io(
            fs.chmod(temporary, info.mode % PERMISSION_MASK),
            temporary
          );
          yield* preserveTimes(fs, temporary, info);
        }
        yield* removeSidecars(fs, temporary);
        yield* removeSidecars(fs, to);
        yield* io(fs.rename(temporary, to), to);
      }),
      cleanup(fs, temporary)
    );
  });

const removeDatabase = (
  fs: FileSystem.FileSystem,
  where: string
): Effect.Effect<void, AgentStateError> =>
  Effect.gen(function* run() {
    yield* io(fs.remove(where, { force: true }), where);
    yield* removeSidecars(fs, where);
  });

const firstFailure = <A, E>(
  results: readonly Result.Result<A, E>[]
): Effect.Effect<void, E> => {
  const failure = results.find(Result.isFailure);
  return failure === undefined ? Effect.void : Effect.fail(failure.failure);
};

const syncDatabases = (
  fs: FileSystem.FileSystem,
  from: string,
  to: string,
  excluded: ReadonlySet<string>,
  removeExtras: boolean
): Effect.Effect<void, AgentStateError> =>
  Effect.gen(function* run() {
    const wanted = yield* findDatabases(fs, from, excluded);
    const copies = yield* Effect.forEach(
      wanted,
      (rel) =>
        Effect.result(
          copyDatabase(fs, path.join(from, rel), path.join(to, rel))
        ),
      { concurrency: 1 }
    );
    let failure = copies.find(Result.isFailure);
    if (removeExtras) {
      const existing = yield* findDatabases(fs, to, excluded);
      const stale = existing.filter((rel) => !wanted.includes(rel));
      const removals = yield* Effect.forEach(
        stale,
        (rel) => Effect.result(removeDatabase(fs, path.join(to, rel))),
        { concurrency: 1 }
      );
      failure ??= removals.find(Result.isFailure);
    }
    if (failure !== undefined) {
      return yield* failure.failure;
    }
  });

// One mapping from AGENT_STATE_DIRS. A source directory the image never made
// is skipped, not failed: the base image may ship state the PVC lacks, and the
// reverse must not be required.
const syncDirectory = (
  fs: FileSystem.FileSystem,
  directory: AgentStateDirectory,
  from: string,
  to: string,
  removeExtras: boolean
): Effect.Effect<void, AgentStateError> =>
  Effect.gen(function* run() {
    if (!(yield* isSourceDirectory(fs, from))) {
      return;
    }
    yield* io(fs.makeDirectory(to, { recursive: true }), to);
    const excluded = new Set(directory.excluded);
    const entries = yield* listEntries(fs, from, excluded);
    yield* Effect.forEach(
      entries,
      (entry) =>
        copyEntry(
          fs,
          path.join(from, entry.path),
          path.join(to, entry.path),
          entry.kind
        ),
      { concurrency: 1, discard: true }
    );
    if (removeExtras) {
      yield* prune(fs, to, new Set(entries.map((entry) => entry.path)));
    }
    yield* syncDatabases(fs, from, to, excluded, removeExtras);
  });

const runDirectories = (
  directories: (
    directory: AgentStateDirectory
  ) => Effect.Effect<void, AgentStateError>
): Effect.Effect<void, AgentStateError> =>
  Effect.gen(function* run() {
    const results = yield* Effect.forEach((directory: AgentStateDirectory) =>
      Effect.result(directories(directory))
    )(AGENT_STATE_DIRS);
    return yield* firstFailure(results);
  });

// PVC copy into the container. Files the image ships but the PVC lacks stay
// where they are because nothing is removed.
export const agentStateRestore = (
  input: AgentStateTarget
): Effect.Effect<void, AgentStateError, FileSystem.FileSystem> =>
  Effect.gen(function* run() {
    const target = yield* decodeTarget(input);
    const fs = yield* FileSystem.FileSystem;
    yield* runDirectories((directory) =>
      syncDirectory(
        fs,
        directory,
        path.join(target.stateDir, directory.state),
        path.join(target.home, directory.home),
        false
      )
    );
  });

const acquireLock = (
  fs: FileSystem.FileSystem,
  lockPath: string
): Effect.Effect<void, AgentStateError> =>
  fs.makeDirectory(lockPath).pipe(
    Effect.mapError(() =>
      error("lock", lockPath, "another save holds the state lock")
    ),
    Effect.retry({
      schedule: Schedule.spaced(Duration.millis(100)),
      times: 100,
    })
  );

const releaseLock = (
  fs: FileSystem.FileSystem,
  lockPath: string
): Effect.Effect<void> => cleanup(fs, lockPath);

// Mirror the container's state onto the PVC. The lock is a directory because
// the periodic save and the shutdown save are separate processes, so an
// in-process semaphore would not serialize them.
export const agentStateSave = (
  input: AgentStateSave
): Effect.Effect<void, AgentStateError, FileSystem.FileSystem> =>
  Effect.gen(function* run() {
    const request = yield* decodeSave(input);
    const fs = yield* FileSystem.FileSystem;
    const lockPath = request.lockPath ?? DEFAULT_LOCK_PATH;
    const body = runDirectories((directory) =>
      syncDirectory(
        fs,
        directory,
        path.join(request.home, directory.home),
        path.join(request.stateDir, directory.state),
        true
      )
    );
    yield* Effect.acquireUseRelease(
      acquireLock(fs, lockPath),
      () => body,
      () => releaseLock(fs, lockPath)
    );
  });
