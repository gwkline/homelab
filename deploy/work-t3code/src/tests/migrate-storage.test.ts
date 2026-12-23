import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Console, Effect, FileSystem, Option } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { assert } from "vitest";

import type { MigrationConfig, WriterConfig } from "../config.ts";
import { migrationError } from "../errors.ts";
import { program } from "../main.ts";
import { mounted } from "../mounted.ts";
import { run } from "../run.ts";
import type { RunOptions } from "../run.ts";
import { validate } from "../validate.ts";
import { noWriters } from "../writers.ts";

const ok = (value: string) => () => Effect.succeed(value);

const withTemp = <A, E>(
  use: (
    root: string
  ) => Effect.Effect<A, E, FileSystem.FileSystem | ChildProcessSpawner>
): Effect.Effect<A, E> =>
  Effect.scoped(
    Effect.gen(function* missingMount() {
      const fs = yield* FileSystem.FileSystem;
      const created = yield* fs
        .makeTempDirectoryScoped({ prefix: "migrate-storage-" })
        .pipe(Effect.orDie);
      const root = yield* fs.realPath(created).pipe(Effect.orDie);
      return yield* use(root);
    })
  ).pipe(Effect.provide(NodeServices.layer));

const makeDirectory = (
  fs: FileSystem.FileSystem,
  target: string
): Effect.Effect<void, never, never> =>
  fs.makeDirectory(target, { recursive: true }).pipe(Effect.orDie);

const hasRsync = spawnSync("rsync", ["--version"]).status === 0;
const hasXattrs = ["setfattr", "getfattr"].every(
  (command) => spawnSync(command, ["--version"]).status === 0
);
const hasSetfacl = spawnSync("setfacl", ["--version"]).status === 0;

it.effect("the CLI keeps help and usage exit statuses through a symlink", () =>
  withTemp((root) =>
    Effect.gen(function* cli() {
      const fs = yield* FileSystem.FileSystem;
      const entry = path.join(root, "migrate-storage.ts");
      yield* fs.symlink(
        fileURLToPath(new URL("../main.ts", import.meta.url)),
        entry
      );
      for (const flag of ["-h", "--help"]) {
        const lines: string[] = [];
        const status = yield* program([flag]).pipe(
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            log: (message) => {
              lines.push(String(message));
            },
          })
        );
        const help = { status, stdout: lines.join("\n") };
        assert.strictEqual(help.status, 0);
        assert.match(help.stdout, /precopy,final,verify/u);
      }
      const invalid = spawnSync(process.execPath, [entry, "verify"], {
        encoding: "utf-8",
      });
      assert.strictEqual(invalid.status, 2);
      assert.match(invalid.stderr, /^usage:/u);
    })
  )
);

it.effect("missing mount fails closed", () =>
  withTemp(() =>
    Effect.gen(function* rootFallback() {
      const error = yield* Effect.flip(
        mounted({ mount: "/", uuid: "expected" }, { findmntUuid: ok("other") })
      );
      assert.strictEqual(error.kind, "mount");
      assert.match(error.message, /not mounted/u);
    })
  )
);

it.effect("root fallback fails closed", () =>
  withTemp(() =>
    Effect.gen(function* pathEscape() {
      const error = yield* Effect.flip(
        mounted(
          { mount: "/", uuid: "expected" },
          { findmntUuid: ok("expected") }
        )
      );
      assert.strictEqual(error.kind, "mount");
      assert.match(error.message, /root filesystem/u);
    })
  )
);

it.effect("path escape and symlink fail", () =>
  withTemp((root) =>
    Effect.gen(function* rwMount() {
      const fs = yield* FileSystem.FileSystem;
      const mount = path.join(root, "ssd");
      const source = path.join(root, "source");
      const outside = path.join(root, "outside");
      yield* makeDirectory(fs, mount);
      yield* makeDirectory(fs, source);
      yield* makeDirectory(fs, outside);

      const config = (destination: string): MigrationConfig => ({
        mount,
        uuid: "expected",
        volumes: [
          { source, destination },
          { source, destination: path.join(mount, "state") },
        ],
      });

      const escaping = yield* Effect.flip(
        validate(config(outside), { mount: ok(mount) })
      );
      assert.strictEqual(escaping.kind, "destination");
      assert.match(escaping.message, /escapes/u);

      yield* fs.symlink(outside, path.join(mount, "redirect"));
      const linked = yield* Effect.flip(
        validate(config(path.join(mount, "redirect", "data")), {
          mount: ok(mount),
        })
      );
      assert.match(linked.message, /escapes/u);

      yield* makeDirectory(fs, path.join(outside, "child"));
      yield* fs.symlink(
        path.join(outside, "child"),
        path.join(mount, "nested")
      );
      const parentAfterLink = yield* Effect.flip(
        validate(config(`${mount}/nested/../data`), { mount: ok(mount) })
      );
      assert.match(parentAfterLink.message, /escapes/u);

      const existing = path.join(mount, "existing");
      const symlink = path.join(mount, "link");
      yield* makeDirectory(fs, existing);
      yield* fs.symlink(existing, symlink);
      const trailingSlash = yield* Effect.flip(
        validate(config(`${symlink}/`), { mount: ok(mount) })
      );
      assert.match(trailingSlash.message, /unsafe destination/u);

      const sourceInside = yield* Effect.flip(
        validate(
          {
            mount,
            uuid: "expected",
            volumes: [
              { source: mount, destination: path.join(mount, "data") },
              { source, destination: path.join(mount, "state") },
            ],
          },
          { mount: ok(mount) }
        )
      );
      assert.strictEqual(sourceInside.kind, "source");
      assert.match(sourceInside.message, /original filesystem/u);
    })
  )
);

it.effect("surviving RW mount blocks the final copy", () =>
  withTemp((root) =>
    Effect.gen(function* zombie() {
      const fs = yield* FileSystem.FileSystem;
      const proc = path.join(root, "proc");
      const process = path.join(proc, "123");
      yield* makeDirectory(fs, path.join(process, "fd"));
      yield* fs.writeFileString(
        path.join(process, "stat"),
        "123 (fixture) S 1 2 3\n"
      );
      const source = path.join(root, "old");
      yield* makeDirectory(fs, source);
      yield* fs.writeFileString(
        path.join(process, "mountinfo"),
        `1 2 8:1 ${source} /data rw - ext4 /dev/a rw\n`
      );
      const config: WriterConfig = { volumes: [{ source }] };

      const error = yield* Effect.flip(noWriters(config, proc));
      assert.strictEqual(error.kind, "writers");
      assert.match(error.message, /mounted writable/u);

      yield* fs.writeFileString(
        path.join(process, "mountinfo"),
        `1 2 8:1 ${source} /data ro - ext4 /dev/a rw\n`
      );
      yield* noWriters(config, proc);
    })
  )
);

it.effect("a zombie has no writers but a live unreadable process fails", () =>
  withTemp((root) =>
    Effect.gen(function* writableDescriptor() {
      const fs = yield* FileSystem.FileSystem;
      const process = path.join(root, "proc", "123");
      yield* makeDirectory(fs, process);
      yield* fs.writeFileString(
        path.join(process, "stat"),
        "123 (terminated worker) Z 1 2 3\n"
      );
      const config: WriterConfig = {
        volumes: [{ source: path.join(root, "source") }],
      };
      yield* noWriters(config, path.join(root, "proc"));

      yield* fs.writeFileString(
        path.join(process, "stat"),
        "123 (live worker) S 1 2 3\n"
      );
      const error = yield* Effect.flip(
        noWriters(config, path.join(root, "proc"), {
          readText: () =>
            Effect.fail(migrationError("proc", "procfs inaccessible")),
        })
      );
      assert.strictEqual(error.kind, "proc");
    })
  )
);

it.effect("a writable descriptor blocks the final copy", () =>
  withTemp((root) =>
    Effect.gen(function* overlapping() {
      const fs = yield* FileSystem.FileSystem;
      const process = path.join(root, "proc", "123");
      yield* makeDirectory(fs, path.join(process, "fd"));
      yield* makeDirectory(fs, path.join(process, "fdinfo"));
      yield* fs.writeFileString(
        path.join(process, "stat"),
        "123 (fixture) S 1 2 3\n"
      );
      const source = path.join(root, "old");
      yield* makeDirectory(fs, source);
      yield* fs.writeFileString(path.join(process, "mountinfo"), "");
      yield* fs.symlink(
        path.join(source, "file"),
        path.join(process, "fd", "9")
      );
      yield* fs.writeFileString(
        path.join(process, "fdinfo", "9"),
        "flags:\t0100002\n"
      );

      const error = yield* Effect.flip(
        noWriters({ volumes: [{ source }] }, path.join(root, "proc"))
      );
      assert.strictEqual(error.kind, "writers");
      assert.match(error.message, /writable descriptor/u);
    })
  )
);

it.effect("overlapping destinations are rejected", () =>
  withTemp((root) =>
    Effect.gen(function* realCopy() {
      const fs = yield* FileSystem.FileSystem;
      const mount = path.join(root, "ssd");
      const source = path.join(root, "source");
      yield* makeDirectory(fs, mount);
      yield* makeDirectory(fs, source);
      const config: MigrationConfig = {
        mount,
        uuid: "expected",
        volumes: [
          { source, destination: path.join(mount, "data") },
          { source, destination: path.join(mount, "data", "state") },
        ],
      };
      const error = yield* Effect.flip(validate(config, { mount: ok(mount) }));
      assert.strictEqual(error.kind, "destination");
      assert.match(error.message, /overlapping/u);
    })
  )
);

it.effect.skipIf(!hasRsync || !hasXattrs || process.platform !== "linux")(
  "the real copy keeps checksums, hardlinks, xattrs and retained delta",
  () =>
    withTemp((root) =>
      Effect.gen(function* checksumDifference() {
        const fs = yield* FileSystem.FileSystem;
        const mount = path.join(root, "ssd");
        yield* makeDirectory(fs, mount);
        const volumes: {
          readonly destination: string;
          readonly source: string;
        }[] = [];
        for (const name of ["data", "state"]) {
          const source = path.join(root, `old-${name}`);
          yield* makeDirectory(fs, source);
          const precious = path.join(source, "precious");
          yield* fs.writeFileString(precious, "ignored but precious\n");
          yield* fs.chmod(precious, 0o640);
          yield* fs.link(precious, path.join(source, "hardlink"));
          yield* fs.symlink("precious", path.join(source, "symlink"));
          if (hasSetfacl) {
            assert.strictEqual(
              spawnSync("setfacl", ["-m", "u:12345:r--", precious]).status,
              0
            );
          }
          assert.strictEqual(
            spawnSync("setfattr", [
              "-n",
              "user.fixture",
              "-v",
              "preserve",
              precious,
            ]).status,
            0
          );
          volumes.push({
            source,
            destination: path.join(mount, name),
          });
        }
        const config: MigrationConfig = {
          mount,
          uuid: "fixture",
          volumes,
        };
        const audit = path.join(mount, "audit");
        const options: RunOptions = {
          validate: () => Effect.succeed(mount),
          mounted: () => Effect.succeed(mount),
          noWriters: () => Effect.void,
        };

        yield* run(config, "precopy", audit, options);
        yield* fs.writeFileString(
          path.join(mount, "data", "stale"),
          "keep rollback"
        );
        yield* run(config, "final", audit, options);
        yield* run(config, "verify", audit, options);

        for (const volume of volumes) {
          const before = path.join(volume.source, "precious");
          const after = path.join(volume.destination, "precious");
          assert.strictEqual(
            yield* fs.readFileString(before),
            yield* fs.readFileString(after)
          );
          const beforeInfo = yield* fs.stat(before);
          const afterInfo = yield* fs.stat(after);
          assert.strictEqual(afterInfo.mode % 4096, beforeInfo.mode % 4096);
          assert.strictEqual(
            Option.getOrThrow(afterInfo.ino),
            Option.getOrThrow(
              (yield* fs.stat(path.join(volume.destination, "hardlink"))).ino
            )
          );
          assert.strictEqual(
            yield* fs.readLink(path.join(volume.destination, "symlink")),
            "precious"
          );
          const xattr = spawnSync("getfattr", [
            "--only-values",
            "-n",
            "user.fixture",
            after,
          ]);
          assert.strictEqual(xattr.status, 0);
          assert.strictEqual(xattr.stdout.toString(), "preserve");
        }
        assert.strictEqual(
          yield* fs.readFileString(
            path.join(audit, "retained-precopy-0", "stale")
          ),
          "keep rollback"
        );

        yield* fs.writeFileString(
          path.join(mount, "data", "precious"),
          "corrupt"
        );
        const error = yield* Effect.flip(run(config, "verify", audit, options));
        assert.strictEqual(error.kind, "verify");
        assert.match(error.message, /unexplained differences/u);
      })
    )
);

it.effect("a checksum difference is not success", () =>
  withTemp((root) =>
    Effect.gen(function* realCopyLoop() {
      const fs = yield* FileSystem.FileSystem;
      const destination = path.join(root, "destination");
      yield* makeDirectory(fs, destination);
      const config: MigrationConfig = {
        mount: root,
        uuid: "expected",
        volumes: [
          {
            source: path.join(root, "source"),
            destination,
          },
        ],
      };
      const options: RunOptions = {
        validate: () => Effect.succeed(root),
        mounted: () => Effect.succeed(root),
        noWriters: () => Effect.void,
        rsync: (args, log) =>
          Effect.gen(function* fakeRsync() {
            assert.include(args, "--checksum");
            assert.include(args, "--dry-run");
            yield* fs
              .writeFileString(log, ">f+++++++++ missing\n")
              .pipe(Effect.orDie);
            return 0;
          }),
      };
      const audit = path.join(root, "audit");
      const receipt = path.join(audit, "verify.json");
      yield* makeDirectory(fs, audit);
      yield* fs.writeFileString(
        receipt,
        '{"mode": "verify", "verified_uuid": "expected", "volumes": 2, "ok": true, "final_verification_required": false}\n'
      );
      const error = yield* Effect.flip(run(config, "verify", audit, options));
      assert.strictEqual(error.kind, "verify");
      assert.match(error.message, /unexplained differences/u);
      assert.isFalse(yield* fs.exists(receipt));
    })
  )
);
