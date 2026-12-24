import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { DiskProbeError, evaluate, HostDisk } from "../src/storage.ts";

const expected = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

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
  "bundled storage CLI rejects root, a wrong mount identity and a negative batch",
  ({ annotate }) => {
    const cli = fileURLToPath(new URL("../dist/storage.mjs", import.meta.url));
    const check = (mount: string, incoming = "0") =>
      spawnSync(
        process.execPath,
        [
          cli,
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
