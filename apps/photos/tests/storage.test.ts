import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import {
  ByteSize,
  Effect,
  FileSystem,
  Layer,
  Option,
  PlatformError,
} from "effect";

import {
  DiskProbeError,
  evaluate,
  HostDisk,
  HostDiskLive,
} from "../src/storage.ts";

const expected = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

const fileInfo = (dev: bigint, ino?: bigint): FileSystem.File.Info => ({
  atime: Option.none(),
  birthtime: Option.none(),
  blksize: Option.none(),
  blocks: Option.none(),
  dev,
  gid: Option.none(),
  ino: Option.fromUndefinedOr(ino),
  mode: 0o755,
  mtime: Option.none(),
  nlink: Option.none(),
  rdev: Option.none(),
  size: ByteSize.bytes(0),
  type: "Directory",
  uid: Option.none(),
});

it.effect("the live disk probe uses injected filesystem identities", () =>
  Effect.gen(function* checkMount() {
    const mount = "/media/fixture";
    let canonical = mount;
    const stats = new Map([
      [mount, fileInfo(2n, 3n)],
      ["/media", fileInfo(1n, 4n)],
      ["/", fileInfo(1n, 2n)],
    ]);
    const fs = FileSystem.makeNoop({
      realPath: () => Effect.sync(() => canonical),
      stat: (path) =>
        Effect.suspend(() => {
          const info = stats.get(path);
          return info === undefined
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  method: "stat",
                  module: "FileSystem",
                })
              )
            : Effect.succeed(info);
        }),
    });
    const check = (path = mount) =>
      HostDisk.use((disk) => disk.mountKind(path)).pipe(
        Effect.provide(
          HostDiskLive.pipe(
            Layer.provide(Layer.succeed(FileSystem.FileSystem, fs)),
            Layer.provide(NodeServices.layer)
          )
        )
      );
    assert.equal(yield* check(), "dedicated");
    stats.set("/media", fileInfo(2n, 3n));
    assert.equal(yield* check(), "dedicated");
    stats.set("/media", fileInfo(2n, 4n));
    assert.equal(yield* check(), "missing_or_root");
    stats.set(mount, fileInfo(1n, 3n));
    assert.equal(yield* check(), "missing_or_root");
    stats.set(mount, { ...fileInfo(2n, 3n), type: "File" });
    assert.equal(yield* check(), "invalid_mount");
    canonical = "/elsewhere";
    assert.equal(yield* check(), "invalid_mount");
    assert.equal(yield* check("relative"), "invalid_mount");
    canonical = mount;
    stats.set(mount, fileInfo(2n));
    assert.ok((yield* Effect.flip(check())) instanceof DiskProbeError);
    stats.delete(mount);
    assert.ok((yield* Effect.flip(check())) instanceof DiskProbeError);
  })
);

it.effect(
  "storage requires a dedicated mount, matching UUID and sufficient writable capacity",
  () =>
    Effect.gen(function* checkStorage() {
      let kind: "dedicated" | "missing_or_root" = "missing_or_root";
      let uuid = "other";
      let readOnly = false;
      let available = 35n;
      let blocks = 100n;
      let identities = 0;
      const disk = HostDisk.of({
        mountKind: () => Effect.sync(() => kind),
        mountInfo: () =>
          Effect.sync(() => {
            identities += 1;
            return { uuid, readOnly };
          }),
        space: () => Effect.sync(() => ({ available, blocks, blockSize: 10n })),
      });
      const check = (required = 0n) =>
        evaluate("/media/fixture", expected, required).pipe(
          Effect.provideService(HostDisk, disk)
        );
      assert.deepEqual(yield* check(), { status: "missing_or_root" });
      assert.equal(identities, 0);
      kind = "dedicated";
      assert.deepEqual(yield* check(), { status: "wrong_filesystem" });
      uuid = expected;
      const capacity = { available_bytes: 350n, capacity_bytes: 1000n };
      assert.deepEqual(yield* check(100n), { status: "ready", capacity });
      assert.deepEqual(yield* check(101n), { status: "pressure", capacity });
      for (available of [-1n, 101n]) {
        assert.deepEqual(yield* check(), { status: "unverified" });
      }
      available = 35n;
      readOnly = true;
      assert.deepEqual(yield* check(), { status: "read_only" });
      readOnly = false;
      blocks = 0n;
      assert.deepEqual(yield* check(), { status: "unverified" });
      assert.deepEqual(
        yield* evaluate("/media/fixture", expected, 0n).pipe(
          Effect.provideService(HostDisk, {
            ...disk,
            mountInfo: () => Effect.fail(new DiskProbeError()),
          })
        ),
        { status: "unverified" }
      );
    })
);

it.skipIf(process.platform !== "linux")(
  "compiled storage CLI rejects root, a wrong mount identity and a negative batch",
  ({ annotate }) => {
    const cli = fileURLToPath(new URL("../dist/storage", import.meta.url));
    const check = (mount: string, incoming = "0") =>
      spawnSync(
        cli,
        [
          mount,
          expected.replaceAll("-", "").toUpperCase(),
          "--incoming-gb",
          incoming,
        ],
        { encoding: "utf-8" }
      );
    const root = check("/");
    assert.equal(root.status, 1, root.stderr);
    assert.equal(root.stdout.trim(), '{"status":"missing_or_root"}');
    assert.equal(check("/", "-1").status, 2);
    const run = (...args: string[]) =>
      spawnSync(cli, args, { encoding: "utf-8" });
    const usage = "Usage: storage <mount> <filesystem_uuid> --incoming-gb <GB>";
    const help = run("--help");
    assert.equal(help.status, 0);
    assert.equal(help.stdout.trim(), usage);
    assert.equal(help.stderr, "");
    for (const invalid of [run(), check("/", "1__2")]) {
      assert.equal(invalid.status, 2);
      assert.equal(invalid.stdout, "");
      assert.equal(invalid.stderr.trim(), usage);
    }
    for (const gb of [" +9_007_199_254_740_993 ", "-0"]) {
      const valid = check("/", gb);
      assert.equal(valid.status, 1, valid.stderr);
      assert.equal(valid.stdout, root.stdout);
      assert.equal(valid.stderr, "");
    }
    const mount = statSync("/dev/shm", { throwIfNoEntry: false });
    if (mount === undefined || mount.dev === statSync("/").dev) {
      return annotate(
        "No separate /dev/shm filesystem for the live identity check"
      );
    }
    const shm = check("/dev/shm");
    assert.equal(shm.status, 1, shm.stderr);
    assert.equal(shm.stdout.trim(), '{"status":"wrong_filesystem"}');
    assert.equal(shm.stderr, "");
  }
);
