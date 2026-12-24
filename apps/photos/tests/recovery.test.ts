import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import Path from "node:path";

import { it as test } from "@effect/vitest";

import { cli, scratch } from "./fixtures.ts";

const fixture = (dir: string) => {
  const root = Path.join(dir, "source");
  const reference = Path.join(dir, "reference");
  for (const section of ["media", "config"]) {
    mkdirSync(Path.join(root, section), { recursive: true });
    writeFileSync(Path.join(root, section, "private"), "original");
  }
  writeFileSync(Path.join(root, "media", ".immich"), "");
  mkdirSync(Path.join(root, "media", "empty"));
  writeFileSync(Path.join(root, "database.dump"), "metadata");
  return { root, reference };
};

// Format-1 reference recorded by the Python CLI for the synthetic tree.
const legacyReference = {
  format: 1,
  database: "45447b7afbd5e544f7d0f1df0fccd26014d9850130abd3f020b89ff96b82079f",
  media: {
    files: 2,
    bytes: 8,
    sha256: "0ed63a0581542504a5c0d1425462d9b9ad416d1bdc06f57e1d2f07888790f701",
  },
  config: {
    files: 1,
    bytes: 8,
    sha256: "eda9ae396823fbdeb09322847f82aa5d889c5bcd079bf034971e89a7128b4069",
  },
};

test("records an interoperable private reference and verifies without the source", () => {
  const dir = scratch();
  const { root, reference } = fixture(dir);
  assert.deepEqual(cli("recovery", 0, "record", root, reference), {
    status: "recorded",
  });
  assert.equal(statSync(reference).mode % 0o1000, 0o600);
  const raw = readFileSync(reference, "utf-8");
  assert.doesNotMatch(raw, /private/u);
  assert.deepEqual(JSON.parse(raw), legacyReference);
  assert.deepEqual(cli("recovery", 1, "record", root, reference), {
    status: "unverified",
  });
  assert.equal(readFileSync(reference, "utf-8"), raw);
  const dest = Path.join(dir, "restored");
  cpSync(root, dest, { recursive: true });
  rmSync(root, { recursive: true });
  writeFileSync(reference, JSON.stringify(legacyReference));
  assert.deepEqual(cli("recovery", 0, "verify", dest, reference), {
    status: "files_verified",
    changed: [],
  });
  renameSync(
    Path.join(dest, "media", "private"),
    Path.join(dest, "media", "renamed")
  );
  writeFileSync(Path.join(dest, "database.dump"), "modified");
  writeFileSync(Path.join(dest, "config", "private"), "tampered");
  assert.deepEqual(cli("recovery", 1, "verify", dest, reference), {
    status: "mismatch",
    changed: ["media", "database", "config"],
  });
});

test("includes empty directories and marker files", () => {
  const { root, reference } = fixture(scratch());
  cli("recovery", 0, "record", root, reference);
  const folder = Path.join(root, "media", "empty");
  rmdirSync(folder);
  assert.deepEqual(cli("recovery", 1, "verify", root, reference).changed, [
    "media",
  ]);
  mkdirSync(folder);
  unlinkSync(Path.join(root, "media", ".immich"));
  assert.deepEqual(cli("recovery", 1, "verify", root, reference).changed, [
    "media",
  ]);
});

test("rejects links and incomplete sets", () => {
  const { root, reference } = fixture(scratch());
  const link = Path.join(root, "media", "link");
  symlinkSync(Path.join(root, "config"), link);
  cli("recovery", 1, "record", root, reference);
  unlinkSync(link);
  writeFileSync(Path.join(root, "database.dump"), "");
  cli("recovery", 1, "record", root, reference);
  assert.equal(existsSync(reference), false);
});

test("rejects untracked sections and missing media", () => {
  const { root, reference } = fixture(scratch());
  const extra = Path.join(root, "external");
  mkdirSync(extra);
  cli("recovery", 1, "record", root, reference);
  rmdirSync(extra);
  unlinkSync(Path.join(root, "media", "private"));
  cli("recovery", 1, "record", root, reference);
  assert.equal(existsSync(reference), false);
});

test("the reference must be external, readable and not a symlink", () => {
  const dir = scratch();
  const { root, reference } = fixture(dir);
  cli("recovery", 1, "record", root, Path.join(root, "config", "reference"));
  const alias = Path.join(dir, "alias");
  symlinkSync(Path.join(root, "config"), alias);
  cli("recovery", 1, "record", root, Path.join(alias, "reference"));
  cli("recovery", 1, "verify", root, reference);
  writeFileSync(reference, "broken");
  cli("recovery", 1, "verify", root, reference);
  const link = Path.join(dir, "link");
  symlinkSync(reference, link);
  cli("recovery", 1, "verify", root, link);
  cli("recovery", 2, "unknown", root, reference);
});
