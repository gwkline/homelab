import {
  open,
  lstat,
  mkdtemp,
  realpath,
  rmdir,
  statfs,
  unlink,
} from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";

import { GIB } from "./config.ts";
import { flock } from "./linux.ts";

const MAX_SCRATCH_BYTES = 16n * BigInt(GIB);
const MODE_BITS = 4096;
export const scratchUnavailable =
  "work scratch unavailable: require a private, quota-limited SSD directory mounted at /tmp";

const directory = async (target: string) => {
  if (
    !path.isAbsolute(target) ||
    path.normalize(target) !== target ||
    path.resolve(target) !== target ||
    (await realpath(target)) !== target
  ) {
    throw new Error("non-canonical scratch or mount path");
  }
  const info = await lstat(target);
  if (!info.isDirectory()) {
    throw new Error("scratch or mount is not a directory");
  }
  return info;
};

const filesystem = (target: string) => statfs(target, { bigint: true });

export const validateScratch = (
  scratch: string,
  guardedMount: string,
  alias = "/tmp",
  measure = filesystem
) =>
  Effect.tryPromise({
    catch: () => new Error(scratchUnavailable),
    try: async () => {
      const [info, guarded, tmp, root] = await Promise.all([
        directory(scratch),
        directory(guardedMount),
        directory(alias),
        lstat("/"),
      ]);
      const mode = info.mode % MODE_BITS;
      if (
        info.dev === root.dev ||
        info.dev !== guarded.dev ||
        info.dev !== tmp.dev ||
        info.ino !== tmp.ino ||
        info.ino === guarded.ino ||
        info.uid !== process.getuid?.() ||
        (mode !== 0o700 && mode !== 0o2700)
      ) {
        throw new Error("incorrect work scratch mount or permissions");
      }
      const [quota, backing] = await Promise.all([
        measure(scratch),
        measure(guardedMount),
      ]);
      const capacity = quota.blocks * quota.frsize;
      if (
        capacity <= 0n ||
        capacity > MAX_SCRATCH_BYTES ||
        capacity >= backing.blocks * backing.frsize
      ) {
        throw new Error("work scratch quota unavailable");
      }

      const probe = await mkdtemp(path.join(scratch, ".probe-"));
      const lock = path.join(probe, "lock");
      try {
        const handle = await open(lock, "wx", 0o600);
        try {
          if (!flock(handle.fd)) {
            throw new Error("work scratch locking unavailable");
          }
        } finally {
          await handle.close();
          await unlink(lock);
        }
      } finally {
        await rmdir(probe);
      }
    },
  });
