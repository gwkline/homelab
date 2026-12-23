import { constants } from "node:fs";
import { lstat, open, stat } from "node:fs/promises";
import path from "node:path";

import { Console, Effect, FileSystem } from "effect";

import { GIB } from "./config.ts";
import { hostError } from "./error.ts";
import { absent, freeBytes, main, output, run, syscall } from "./host.ts";

const TARGET = "/srv/work-docker";
const BASE = "/var/lib/work-desktop-vm";
const IMAGE = path.join(BASE, "work-data.img");
const UNIT = String.raw`srv-work\x2ddocker.mount`;
const UNIT_FILE = path.join("/etc/systemd/system", UNIT);

const MOUNT_UNIT = `[Unit]
Description=Dedicated work desktop VM filesystem
After=local-fs-pre.target
Before=work-docker-network.service

[Mount]
What=${IMAGE}
Where=${TARGET}
Type=ext4
Options=loop,nodev,nosuid

[Install]
WantedBy=multi-user.target
`;

const paths = { base: BASE, image: IMAGE, target: TARGET, unit: UNIT_FILE };
export const checkStoragePaths = Effect.fnUntraced(function* checkStoragePaths(
  files: typeof paths
) {
  if (
    (yield* absent(files.base)) ||
    !(yield* syscall(() => lstat(files.base))).isDirectory()
  ) {
    return yield* Effect.fail(hostError("Unexpected base directory"));
  }
  for (const [file, name] of [
    [files.image, "Image path"],
    [files.target, "Mountpoint"],
    [files.unit, "Mount unit"],
  ] as const) {
    if (!(yield* absent(file))) {
      return yield* Effect.fail(hostError(`${name} already exists`));
    }
  }
});

const createImage = Effect.fnUntraced(function* createImage() {
  return yield* Effect.acquireUseRelease(
    syscall(() =>
      open(
        IMAGE,
        constants.O_CREAT +
          constants.O_EXCL +
          constants.O_RDWR +
          constants.O_NOFOLLOW,
        0o600
      )
    ),
    (file) => syscall(() => file.stat({ bigint: true })),
    (file) => syscall(() => file.close()).pipe(Effect.ignore)
  );
});

const desktopStorage = Effect.gen(function* desktopStorage() {
  if (process.argv.length > 2) {
    if (["--help", "-h"].includes(process.argv[2] ?? "")) {
      return yield* Console.log("Usage: desktop-storage.mjs");
    }
    return yield* Effect.fail(hostError("Usage: desktop-storage.mjs"));
  }
  yield* checkStoragePaths(paths);
  if ((yield* freeBytes(BASE)) < 240 * GIB) {
    return yield* Effect.fail(
      hostError(
        "Not enough real host filesystem headroom for 120 GiB reservation"
      )
    );
  }
  const original = yield* createImage();
  yield* run("fallocate", ["-l", "120G", IMAGE]);
  const image = yield* syscall(() => lstat(IMAGE, { bigint: true }));
  if (
    !image.isFile() ||
    image.nlink !== 1n ||
    image.uid !== 0n ||
    image.dev !== original.dev ||
    image.ino !== original.ino
  ) {
    return yield* Effect.fail(
      hostError("Image identity changed; refusing format")
    );
  }
  yield* run("mkfs.ext4", ["-q", "-F", "-m", "0", IMAGE]);
  // mkfs discards backing extents; reserve them again before mounting.
  yield* run("fallocate", ["-l", "120G", IMAGE]);
  yield* run("install", ["-d", "-m", "0755", TARGET]);
  const fs = yield* FileSystem.FileSystem;
  yield* fs.writeFileString(UNIT_FILE, MOUNT_UNIT);
  yield* fs.chmod(UNIT_FILE, 0o644);
  yield* run("systemd-analyze", ["verify", UNIT_FILE]);
  yield* run("systemctl", ["daemon-reload"]);
  yield* run("systemctl", ["enable", "--now", UNIT]);
  yield* run("udevadm", ["settle"]);
  yield* run("findmnt", [
    "--mountpoint",
    TARGET,
    "-o",
    "TARGET,SOURCE,FSTYPE,OPTIONS",
  ]);
  const uuid = yield* output("findmnt", [
    "-n",
    "-o",
    "UUID",
    "--mountpoint",
    TARGET,
  ]);
  const device = path.join("/dev/disk/by-uuid", uuid);
  if (
    !uuid ||
    (yield* absent(device)) ||
    !(yield* syscall(() => stat(device))).isBlockDevice()
  ) {
    return yield* Effect.fail(
      hostError("Loop filesystem UUID is not resolvable")
    );
  }
  yield* Console.log(`filesystem UUID: ${uuid}`);
  yield* run("df", ["-h", TARGET, "/"]);
});

main(import.meta.url, desktopStorage);
