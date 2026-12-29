import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import Path from "node:path";

import {
  Context,
  Data,
  Effect,
  Layer,
  Predicate,
  Result,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export class Unreadable extends Data.TaggedError("Unreadable")<{
  readonly missing?: boolean;
}> {}

const fileIO = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({
    catch: (cause) =>
      new Unreadable({
        missing:
          Predicate.hasProperty(cause, "code") && cause.code === "ENOENT",
      }),
    try: operation,
  });

type RawPath = string | Buffer;
export type RawFileInfo = Pick<
  BigIntStats,
  | "ctimeNs"
  | "dev"
  | "ino"
  | "isDirectory"
  | "isFile"
  | "mode"
  | "mtimeNs"
  | "size"
>;

interface RawFileHandle {
  readonly close: Effect.Effect<void, Unreadable>;
  readonly read: (buffer: Buffer) => Effect.Effect<number, Unreadable>;
  readonly readText: Effect.Effect<string, Unreadable>;
  readonly stat: Effect.Effect<RawFileInfo, Unreadable>;
}

export interface RawFileOperations {
  readonly lstat: (path: RawPath) => Effect.Effect<RawFileInfo, Unreadable>;
  readonly openRead: (
    path: RawPath
  ) => Effect.Effect<RawFileHandle, Unreadable>;
  readonly readdir: (
    path: RawPath
  ) => Effect.Effect<readonly Buffer[], Unreadable>;
  readonly realpath: (path: string) => Effect.Effect<string, Unreadable>;
}

export const RawFiles = Context.Service<RawFileOperations>(
  "homelab/photos/RawFiles"
);

export const RawFilesLive = Layer.succeed(RawFiles, {
  lstat: (path) => fileIO(() => lstat(path, { bigint: true })),
  openRead: (path) =>
    fileIO(() =>
      open(
        path,
        // oxlint-disable-next-line no-bitwise -- POSIX open flags are a bitmask.
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      )
    ).pipe(
      Effect.map((file) => ({
        close: fileIO(() => file.close()),
        read: (buffer: Buffer) =>
          fileIO(() => file.read(buffer)).pipe(
            Effect.map(({ bytesRead }) => bytesRead)
          ),
        readText: fileIO(() => file.readFile("utf-8")),
        stat: fileIO(() => file.stat({ bigint: true })),
      }))
    ),
  readdir: (path) => fileIO(() => readdir(path, { encoding: "buffer" })),
  realpath: (path) => fileIO(() => realpath(path)),
});

// Keep raw POSIX names for sorting, opening and hashing recovery paths.
export const entryPath = (folder: string | Buffer, name: Buffer) =>
  Buffer.concat([Buffer.from(folder), Buffer.from(Path.sep), name]);

const cleanPath = (path: string) =>
  path
    .split(Path.sep)
    .filter((part) => part !== "" && part !== ".")
    .join(Path.sep);

export const inputPath = (path: string) =>
  `${Path.isAbsolute(path) ? Path.sep : ""}${cleanPath(path)}` || ".";

export const fileInfo = (path: string | Buffer) =>
  RawFiles.use((files) => files.lstat(path));

const sameObject = (a: RawFileInfo, b: RawFileInfo) =>
  a.dev === b.dev && a.ino === b.ino;

const unchanged = (before: RawFileInfo, after: RawFileInfo) =>
  sameObject(before, after) &&
  before.mode === after.mode &&
  before.size === after.size &&
  before.mtimeNs === after.mtimeNs &&
  before.ctimeNs === after.ctimeNs;

export const identity = (info: RawFileInfo) => `${info.dev}:${info.ino}`;

export const readDirectory = Effect.fnUntraced(function* readDirectory(
  path: string | Buffer,
  before: RawFileInfo
) {
  if (!before.isDirectory() || !unchanged(before, yield* fileInfo(path))) {
    return yield* new Unreadable({});
  }
  const names = yield* RawFiles.use((files) => files.readdir(path));
  if (!unchanged(before, yield* fileInfo(path))) {
    return yield* new Unreadable({});
  }
  return names;
});

export const extension = (name: Buffer) => {
  const dot = name.lastIndexOf(46);
  return dot <= 0 ||
    dot === name.length - 1 ||
    name.subarray(0, dot).every((byte) => byte === 46)
    ? ""
    : name.subarray(dot).toString().toLowerCase();
};

export const libraryBundle = (name: string) =>
  name.toLowerCase().endsWith(".photoslibrary");

export const containsLibrary = (path: string) =>
  path.split(Path.sep).some(libraryBundle);

const dataless = Effect.fnUntraced(function* dataless(path: Buffer) {
  // Node doesn't expose st_flags. On macOS, inspect SF_DATALESS before
  // opening a file so an offline scan won't trigger a cloud download.
  if (process.platform !== "darwin") {
    return false;
  }
  const name = path.toString();
  if (!Buffer.from(name).equals(path)) {
    return yield* new Unreadable({});
  }
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const stat = ChildProcess.make("/usr/bin/stat", ["-f", "%f", "--", name], {
    stderr: "ignore",
  });
  const flags = yield* Effect.scoped(
    Effect.gen(function* flags() {
      const handle = yield* spawner.spawn(stat);
      const output = yield* Stream.mkString(
        handle.stdout.pipe(Stream.decodeText())
      );
      if ((yield* handle.exitCode) !== 0 || !/^\d+$/u.test(output.trim())) {
        return yield* new Unreadable({});
      }
      return BigInt(output.trim());
    })
  );
  // oxlint-disable-next-line no-bitwise -- BSD file flags are a bitmask.
  return (flags & 0x40_00_00_00n) !== 0n;
});

export const placeholder = (path: Buffer, ext: string) =>
  ext === ".icloud" ? Effect.succeed(true) : dataless(path);

const withStableFile = <A>(
  path: string | Buffer,
  before: RawFileInfo,
  read: (file: RawFileHandle) => Effect.Effect<A, Unreadable>
) =>
  Effect.scoped(
    Effect.gen(function* readStableFile() {
      const file = yield* Effect.acquireRelease(
        RawFiles.use((files) => files.openRead(path)),
        (handle) => Effect.ignore(handle.close)
      );
      if (!unchanged(before, yield* file.stat)) {
        return yield* new Unreadable({});
      }
      const content = yield* read(file);
      if (!unchanged(before, yield* file.stat)) {
        return yield* new Unreadable({});
      }
      return content;
    })
  );

export const fingerprint = (path: string | Buffer, before: RawFileInfo) =>
  withStableFile(
    path,
    before,
    Effect.fnUntraced(function* hashFile(file) {
      const digest = createHash("sha256");
      const block = Buffer.allocUnsafe(1024 * 1024);
      let size = 0n;
      while (true) {
        const bytesRead = yield* file.read(block);
        if (bytesRead === 0) {
          break;
        }
        digest.update(block.subarray(0, bytesRead));
        size += BigInt(bytesRead);
      }
      if (size !== before.size) {
        return yield* new Unreadable({});
      }
      return digest.digest();
    })
  );

export const checkReadable = (path: Buffer, before: RawFileInfo) =>
  withStableFile(
    path,
    before,
    Effect.fnUntraced(function* readByte(file) {
      const bytesRead = yield* file.read(Buffer.alloc(1));
      if (bytesRead !== 1) {
        return yield* new Unreadable({});
      }
    })
  );

export const readReference = (path: string, before: RawFileInfo) =>
  withStableFile(path, before, (file) => file.readText);

export const existingPath = (path: string) =>
  RawFiles.use((files) => files.realpath(path));

export const outputPath = (
  path: string
): Effect.Effect<string, Unreadable, RawFileOperations> =>
  Effect.gen(function* resolveOutput() {
    const resolved = yield* Effect.result(existingPath(path));
    if (Result.isSuccess(resolved)) {
      return resolved.success;
    }
    const parent = Path.dirname(path);
    if (!resolved.failure.missing || parent === path) {
      return yield* resolved.failure;
    }
    return Path.join(yield* outputPath(parent), Path.basename(path));
  });

export const isWithin = (path: string, parent: string) => {
  const suffix = Path.relative(parent, path);
  return (
    suffix !== "" &&
    suffix !== ".." &&
    !suffix.startsWith(`..${Path.sep}`) &&
    !Path.isAbsolute(suffix)
  );
};

export interface ExportRoot {
  readonly info: RawFileInfo;
  readonly path: string;
}

export const exportRoot = Effect.fnUntraced(function* exportRoot(
  path: string
): Effect.fn.Return<ExportRoot, Unreadable, RawFileOperations> {
  const info = yield* fileInfo(path);
  if (!info.isDirectory()) {
    return yield* new Unreadable({});
  }
  const resolved = yield* existingPath(path);
  if (
    containsLibrary(resolved) ||
    !unchanged(info, yield* fileInfo(resolved))
  ) {
    return yield* new Unreadable({});
  }
  return { info, path: resolved };
});

export const overlaps = (a: ExportRoot, b: ExportRoot) =>
  sameObject(a.info, b.info) ||
  isWithin(a.path, b.path) ||
  isWithin(b.path, a.path);
