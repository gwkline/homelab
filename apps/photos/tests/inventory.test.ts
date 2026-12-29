import assert from "node:assert/strict";
import {
  linkSync,
  mkdirSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import Path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import {
  entryPath,
  exportRoot,
  fileInfo,
  fingerprint,
  RawFiles,
  RawFilesLive,
  Unreadable,
} from "../src/files.ts";
import { scan } from "../src/inventory.ts";
import { cli, invokeFixtureCli, scratch } from "./fixtures.ts";

const check = (root: string, code: number, ...args: string[]) =>
  cli("inventory", code, root, "--annual-gb", "250", ...args);

const trees = (parent: string) => {
  const a = Path.join(parent, "export");
  const b = Path.join(parent, "backup");
  mkdirSync(a);
  mkdirSync(b);
  return { a, b };
};

it("estimates a nonempty export without exposing file names", () => {
  const { a } = trees(scratch());
  check(a, 1);
  for (const name of ["private.HEIC", "private.mov", "private.xmp"]) {
    writeFileSync(Path.join(a, name), "x");
  }
  const result = check(a, 0);
  assert.equal(result.primary_gb_3y, 1201);
  assert.equal(result.status, "estimate_only");
  for (const key of ["photos", "videos", "other"]) {
    assert.equal(result.export[key], 1);
  }
});

it("counts duplicate content, allows renames and catches corruption", () => {
  const { a, b } = trees(scratch());
  for (const name of ["private.jpg", "extra.jpg"]) {
    writeFileSync(Path.join(a, name), "a");
  }
  writeFileSync(Path.join(b, "renamed.jpg"), "a");
  assert.equal(check(a, 1, "--copy", b).missing, 1);
  writeFileSync(Path.join(b, "copy.jpg"), "b");
  const result = check(a, 1, "--copy", b);
  assert.deepEqual([result.missing, result.extra], [1, 1]);
  writeFileSync(Path.join(b, "copy.jpg"), "a");
  assert.equal(check(a, 0, "--copy", b).status, "matched");
});

it("rejects incomplete, linked and overlapping trees", () => {
  const parent = scratch();
  const { a, b } = trees(parent);
  writeFileSync(Path.join(a, "private.jpg"), "a");
  writeFileSync(Path.join(a, "private.icloud"), "");
  symlinkSync(b, Path.join(a, "link"));
  writeFileSync(Path.join(a, "empty"), "");
  mkdirSync(Path.join(a, "private.photoslibrary"));
  const result = check(a, 1);
  assert.equal(result.export.unresolved, 4);
  assert.equal(result.export.placeholders, 1);
  assert.equal("primary_gb_3y" in result, false);
  check(a, 2, "--copy", a);
  check(a, 2, "--copy", parent);
  check(`${Path.join(a, "link")}/`, 2);
});

it("known missing originals block a match; unknown is distinct from zero", () => {
  const { a, b } = trees(scratch());
  for (const root of [a, b]) {
    writeFileSync(Path.join(root, "private.heic"), "photo");
    writeFileSync(Path.join(root, "private.mov"), "video data");
    writeFileSync(Path.join(root, "private.xmp"), "edit");
  }
  const result = check(a, 1, "--copy", b, "--unexported", "1");
  assert.equal(result.status, "review");
  assert.equal(result.unexported, 1);
  assert.equal("primary_gb_3y" in result, false);
  assert.deepEqual(
    [
      result.export.photos_bytes,
      result.export.videos_bytes,
      result.export.other_bytes,
    ],
    [5, 10, 4]
  );
  assert.equal(check(a, 0).unexported, null);
  assert.equal(check(a, 0, "--unexported=0").unexported, 0);
  check(a, 2, "--unexported", "-1");
  cli("inventory", 2, a);
  cli("inventory", 2, a, "--annual-gb", "0.5");
});

it("hard links do not count as independent copies", () => {
  const { a, b } = trees(scratch());
  const original = Path.join(a, "private.jpg");
  const alias = Path.join(b, "renamed.jpg");
  writeFileSync(original, "photo");
  linkSync(original, alias);
  const result = check(a, 1, "--copy", b);
  assert.equal(result.shared_files, 1);
  assert.deepEqual([result.missing, result.extra], [0, 0]);
  unlinkSync(alias);
  writeFileSync(alias, "photo");
  assert.equal(check(a, 0, "--copy", b).shared_files, 0);
});

it("preserves count syntax and sanitized validation messages", () => {
  const { a } = trees(scratch());
  writeFileSync(Path.join(a, "private.jpg"), "a");
  const result = cli(
    "inventory",
    0,
    a,
    "--annual-gb",
    " +2_50 ",
    "--unexported",
    "-0"
  );
  assert.equal(result.annual_gb, 250);
  assert.equal(result.unexported, 0);
  const invalid = invokeFixtureCli(
    "inventory",
    a,
    "--annual-gb",
    "private",
    "--unexported="
  );
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  assert.equal(
    invalid.stderr,
    "inventory: error: missing item count must be a nonnegative integer\n"
  );
  const growth = invokeFixtureCli("inventory", a, "--annual-gb", "1__0");
  assert.equal(growth.status, 2);
  assert.equal(growth.stdout, "");
  assert.equal(
    growth.stderr,
    "inventory: error: growth must be a nonnegative integer\n"
  );
});

it("refuses a subdirectory of a live library", () => {
  const a = Path.join(scratch(), "private.photoslibrary", "originals");
  mkdirSync(a, { recursive: true });
  writeFileSync(Path.join(a, "private.jpg"), "photo");
  check(a, 2);
});

it.effect("an unreadable estimate is unresolved", () =>
  Effect.gen(function* checkUnreadable() {
    const { a } = trees(scratch());
    writeFileSync(Path.join(a, "private.jpg"), "photo");
    const files = yield* RawFiles;
    const root = yield* exportRoot(a);
    const denied = Layer.succeed(RawFiles, {
      ...files,
      openRead: () => Effect.fail(new Unreadable({})),
    });
    const result = yield* scan(root, false).pipe(Effect.provide(denied));
    assert.equal(result.totals.unresolved, 1);
    assert.equal(result.totals.files, 0);
  }).pipe(Effect.provide([NodeServices.layer, RawFilesLive]))
);

it.effect("keeps byte filenames and closes a file changed during a read", () =>
  Effect.gen(function* checkChangedFile() {
    const { a } = trees(scratch());
    const path = entryPath(
      a,
      process.platform === "darwin"
        ? Buffer.from("private.jpg")
        : Buffer.from([255, 46, 106, 112, 103])
    );
    writeFileSync(path, "photo");
    const root = yield* exportRoot(a);
    const stable = yield* scan(root, true);
    assert.equal(stable.totals.photos, 1);
    assert.equal(stable.totals.unresolved, 0);
    const files = yield* RawFiles;
    let closed = 0;
    const changed = Layer.succeed(RawFiles, {
      ...files,
      openRead: (candidate) =>
        Effect.map(files.openRead(candidate), (file) => {
          assert.deepEqual(candidate, path);
          let sampled = false;
          return {
            ...file,
            close: file.close.pipe(
              Effect.andThen(
                Effect.sync(() => {
                  closed += 1;
                })
              )
            ),
            stat: file.stat.pipe(
              Effect.map((info) => {
                if (!sampled) {
                  sampled = true;
                  return info;
                }
                return { ...info, mtimeNs: info.mtimeNs + 1n };
              })
            ),
          };
        }),
    });
    const result = yield* scan(root, true).pipe(Effect.provide(changed));
    assert.equal(result.totals.unresolved, 1);
    assert.equal(result.totals.files, 0);
    assert.equal(closed, 1);
  }).pipe(Effect.provide([NodeServices.layer, RawFilesLive]))
);

it.effect("refuses both file and symlink replacements after enumeration", () =>
  Effect.gen(function* checkReplacement() {
    const dir = scratch();
    const path = Path.join(dir, "private.jpg");
    const replacement = Path.join(dir, "replacement.jpg");
    writeFileSync(path, "original");
    const before = yield* fileInfo(path);
    writeFileSync(replacement, "replaced");
    renameSync(replacement, path);
    assert.equal(
      (yield* Effect.flip(fingerprint(path, before)))._tag,
      "Unreadable"
    );
    renameSync(path, replacement);
    symlinkSync(replacement, path);
    assert.equal(
      (yield* Effect.flip(fingerprint(path, before)))._tag,
      "Unreadable"
    );
  }).pipe(Effect.provide(RawFilesLive))
);
