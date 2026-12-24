import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import sqlite, { DatabaseSync } from "node:sqlite";

import {
  Clock,
  Data,
  Duration,
  Effect,
  FileSystem,
  Option,
  Predicate,
  Result,
  Schedule,
  Schema,
} from "effect";

// Mirror agent state between the container's home and the data PVC. Saves
// propagate deletions (a logout stays logged out). SQLite's backup API
// keeps a snapshot taken mid-write from tearing.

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
const MAX_WAL_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_IDLE_SECS = 24 * 60 * 60;
const NS_PER_MS = 1_000_000;

// chmod takes the permission and setuid bits; the file-type bits above them
// are not permissions.
const MODE_BITS = 4096;

const isDatabaseName = (name: string): boolean =>
  DATABASE_SUFFIXES.some((suffix) => name.endsWith(suffix));

// The mirror pass leaves SQLite files for the backup pass, which removes
// stale sidecars when it rewrites a database.
const isSqliteArtifact = (name: string): boolean =>
  isDatabaseName(name) ||
  DATABASE_SUFFIXES.some((suffix) =>
    SIDECAR_SUFFIXES.some((sidecar) => name.endsWith(`${suffix}${sidecar}`))
  );

const io = <A, E extends { readonly message: string }, R>(
  effect: Effect.Effect<A, E, R>,
  where: string
): Effect.Effect<A, AgentStateError, R> =>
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
): Effect.Effect<boolean, AgentStateError> =>
  io(
    fs.stat(from).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.catchIf(
        (failure) => failure.reason._tag === "NotFound",
        () => Effect.succeed(false)
      )
    ),
    from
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
    yield* io(fs.makeDirectory(where, { mode: 0o700, recursive: true }), where);
  });

const copyRegularFile = (
  fs: FileSystem.FileSystem,
  from: string,
  to: string
): Effect.Effect<void, AgentStateError> =>
  Effect.gen(function* run() {
    const info = yield* io(fs.stat(from), from);
    const existing = yield* Effect.option(fs.lstat(to));
    if (
      Option.isSome(existing) &&
      existing.value.type === "File" &&
      existing.value.size === info.size &&
      existing.value.mode === info.mode &&
      Option.isSome(existing.value.mtime) &&
      Option.isSome(info.mtime) &&
      existing.value.mtime.value.getTime() === info.mtime.value.getTime()
    ) {
      return;
    }
    const directory = path.dirname(to);
    yield* io(fs.makeDirectory(directory, { recursive: true }), directory);
    if (Option.isSome(existing) && existing.value.type === "Directory") {
      yield* io(fs.remove(to, { force: true, recursive: true }), to);
    }
    yield* Effect.scoped(
      Effect.gen(function* replace() {
        const staging = yield* io(
          fs.makeTempDirectoryScoped({ directory }),
          directory
        );
        const temporary = path.join(staging, "file");
        yield* io(fs.copyFile(from, temporary), from);
        yield* io(fs.chmod(temporary, info.mode % MODE_BITS), temporary);
        yield* preserveTimes(fs, temporary, info);
        yield* io(fs.rename(temporary, to), to);
      })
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
    const existing = yield* Effect.option(fs.readLink(to));
    if (Option.contains(existing, target)) {
      return;
    }
    yield* io(fs.remove(to, { force: true, recursive: true }), to);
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

const fileMetadata = (where: string) =>
  // @effect-diagnostics-next-line unknownInEffectCatch:off
  Effect.tryPromise({
    catch: (cause) => cause,
    try: () => stat(where, { bigint: true }),
  });

const metadataToken = (info: BigIntStats): string =>
  [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");

const fileToken = (where: string) =>
  fileMetadata(where).pipe(
    Effect.map((info) => (info.isFile() ? metadataToken(info) : null)),
    Effect.orElseSucceed(() => null)
  );

const hasSidecar = (fs: FileSystem.FileSystem, where: string) =>
  fs.lstat(where).pipe(
    Effect.as(true),
    Effect.orElseSucceed((failure) => failure.reason._tag !== "NotFound")
  );

const walToken = Effect.fnUntraced(function* walFingerprint(
  fs: FileSystem.FileSystem,
  from: string
) {
  const wal = `${from}-wal`;
  const info = yield* fileMetadata(wal).pipe(
    Effect.catchIf(
      (cause) =>
        Predicate.hasProperty(cause, "code") && cause.code === "ENOENT",
      () => Effect.succeed(null)
    )
  );
  if (info === null || (info.isFile() && info.size === 0n)) {
    return "";
  }
  if (!info.isFile() || info.size > MAX_WAL_BYTES) {
    return null;
  }
  const contents = yield* Effect.scoped(
    Effect.flatMap(fs.open(wal, { flag: "r" }), (file) =>
      file.readAlloc(MAX_WAL_BYTES + 1)
    )
  );
  if (Option.isNone(contents) || BigInt(contents.value.length) !== info.size) {
    return null;
  }
  return `${metadataToken(info)}:${createHash("sha256").update(contents.value).digest("hex")}`;
});

const sourceToken = Effect.fnUntraced(function* sourceFingerprint(
  fs: FileSystem.FileSystem,
  from: string
) {
  const main = yield* fileToken(from);
  if (main === null || (yield* hasSidecar(fs, `${from}-journal`))) {
    return null;
  }
  const wal = yield* walToken(fs, from).pipe(Effect.orElseSucceed(() => null));
  return wal === null ? null : `${main}:${wal}`;
});

const Snapshot = Schema.fromJsonString(
  Schema.Struct({
    dest: Schema.String,
    recorded_ns: Schema.Finite,
    source: Schema.String,
  })
);

const snapshotPath = (cache: string, from: string, to: string): string =>
  path.join(
    cache,
    `${createHash("sha256").update(from).update("\0").update(to).digest("hex")}.json`
  );

const cacheSettings = () => {
  const raw = process.env.AGENT_STATE_SQLITE_MAX_IDLE_SECS?.trim() ?? "";
  const idle = /^[+-]?\d+$/u.test(raw) ? Number(raw) : DEFAULT_MAX_IDLE_SECS;
  return {
    directory:
      process.env.AGENT_STATE_SQLITE_CACHE ||
      "/tmp/t3-agent-state-sqlite-cache",
    maxAgeMs: Math.max(0, idle) * 1000,
  };
};

const canSkipBackup = Effect.fnUntraced(function* checkSnapshot(
  fs: FileSystem.FileSystem,
  record: string,
  maxAgeMs: number,
  source: string,
  to: string
) {
  for (const suffix of SIDECAR_SUFFIXES) {
    if (yield* hasSidecar(fs, `${to}${suffix}`)) {
      return false;
    }
  }
  const dest = yield* fileToken(to);
  const cached = yield* fs
    .readFileString(record)
    .pipe(Effect.flatMap(Schema.decodeEffect(Snapshot)), Effect.option);
  if (Option.isNone(cached)) {
    return false;
  }
  const now = yield* Clock.currentTimeMillis;
  const age = now - cached.value.recorded_ns / NS_PER_MS;
  return (
    cached.value.source === source &&
    cached.value.dest === dest &&
    age >= 0 &&
    age < maxAgeMs
  );
});

const rememberBackup = Effect.fnUntraced(function* storeSnapshot(
  fs: FileSystem.FileSystem,
  record: string,
  before: string,
  from: string,
  to: string
) {
  // A write during backup can make the snapshot older than the current source.
  if ((yield* sourceToken(fs, from)) !== before) {
    return;
  }
  const dest = yield* fileToken(to);
  if (dest === null) {
    return;
  }
  yield* Effect.scoped(
    Effect.gen(function* write() {
      const directory = path.dirname(record);
      yield* fs.makeDirectory(directory, { mode: 0o700, recursive: true });
      const staging = yield* fs.makeTempDirectoryScoped({ directory });
      const temporary = path.join(staging, "snapshot.json");
      const now = yield* Clock.currentTimeMillis;
      const contents = yield* Schema.encodeEffect(Snapshot)({
        dest,
        recorded_ns: now * NS_PER_MS,
        source: before,
      });
      yield* fs.writeFileString(temporary, contents, { mode: 0o600 });
      yield* fs.rename(temporary, record);
    })
  ).pipe(Effect.ignore);
});

const sqliteCode = (cause: unknown): number | undefined =>
  Predicate.hasProperty(cause, "errcode") && typeof cause.errcode === "number"
    ? cause.errcode % 256
    : undefined;

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_NOTADB = 26;

const tryBackup = (
  from: string,
  to: string
): Effect.Effect<boolean, AgentStateError> =>
  Effect.tryPromise({
    catch: sqliteCode,
    // @effect-diagnostics-next-line asyncFunction:off
    try: async () => {
      const database = new DatabaseSync(from, { readOnly: true });
      try {
        // Probe through the connection: Node's backup can report SQLITE_OK
        // instead of SQLITE_BUSY on a source locked by a rollback writer.
        database.prepare("PRAGMA schema_version").get();
        await sqlite.backup(database, to);
      } finally {
        database.close();
      }
    },
  }).pipe(
    Effect.uninterruptible,
    Effect.retry({
      schedule: Schedule.spaced(Duration.millis(100)),
      times: 99,
      while: (code) =>
        code === SQLITE_BUSY || code === SQLITE_LOCKED || code === 0,
    }),
    Effect.as(true),
    Effect.catchIf(
      (code) => code === SQLITE_NOTADB,
      () => Effect.succeed(false)
    ),
    Effect.mapError(() => error("sqlite", from, "cannot back up the database"))
  );

// Writes the backup to a temporary name and renames it into place, so a reader
// sees either the previous database or the complete new one. A file merely
// named like a database is copied the same atomic way instead of being lost.
const copyDatabase = (
  fs: FileSystem.FileSystem,
  from: string,
  to: string,
  cache: ReturnType<typeof cacheSettings> | undefined
): Effect.Effect<void, AgentStateError> =>
  Effect.gen(function* run() {
    const record =
      cache === undefined ? undefined : snapshotPath(cache.directory, from, to);
    const before = record === undefined ? null : yield* sourceToken(fs, from);
    if (
      cache !== undefined &&
      record !== undefined &&
      before !== null &&
      (yield* canSkipBackup(fs, record, cache.maxAgeMs, before, to))
    ) {
      return;
    }
    const directory = path.dirname(to);
    yield* io(fs.makeDirectory(directory, { recursive: true }), directory);
    yield* Effect.scoped(
      Effect.gen(function* replace() {
        const staging = yield* io(
          fs.makeTempDirectoryScoped({ directory }),
          directory
        );
        const temporary = path.join(staging, "database");
        const info = yield* io(fs.stat(from), from);
        const backedUp = yield* tryBackup(from, temporary);
        if (!backedUp) {
          yield* io(fs.copyFile(from, temporary), from);
          yield* preserveTimes(fs, temporary, info);
        }
        yield* io(
          Effect.scoped(
            Effect.flatMap(
              fs.open(temporary, { flag: "r" }),
              (file) => file.sync
            )
          ),
          temporary
        );
        yield* io(
          fs.chmod(temporary, backedUp ? 0o600 : info.mode % MODE_BITS),
          temporary
        );
        yield* removeSidecars(fs, to);
        yield* io(fs.rename(temporary, to), to);
      })
    );
    if (record !== undefined && before !== null) {
      yield* rememberBackup(fs, record, before, from, to);
    }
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
    const cache = removeExtras ? cacheSettings() : undefined;
    const copies = yield* Effect.forEach(
      wanted,
      (rel) =>
        Effect.result(
          copyDatabase(fs, path.join(from, rel), path.join(to, rel), cache)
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
    const excluded = new Set(directory.excluded);
    const entries = yield* listEntries(fs, from, excluded);
    yield* ensureDirectory(fs, to);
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
    const directories = entries
      .filter((entry) => entry.kind === "directory")
      .map((entry) => entry.path)
      .toReversed();
    for (const rel of [...directories, ""]) {
      const source = path.join(from, rel);
      const destination = path.join(to, rel);
      const info = yield* io(fs.stat(source), source);
      yield* io(fs.chmod(destination, info.mode % MODE_BITS), destination);
      yield* preserveTimes(fs, destination, info);
    }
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
      times: 99,
    })
  );

const releaseLock = (
  fs: FileSystem.FileSystem,
  lockPath: string
): Effect.Effect<void, AgentStateError> =>
  io(fs.remove(lockPath, { force: true }), lockPath);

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
