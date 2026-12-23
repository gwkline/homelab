import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import Path from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

export const scratch = (t: TestContext) => {
  const path = mkdtempSync(Path.join(tmpdir(), "photos-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
};

export const cli = (
  command: "inventory" | "recovery" | "pilot",
  code: number,
  ...args: string[]
) => {
  const script = fileURLToPath(
    new URL(`../src/${command}.ts`, import.meta.url)
  );
  const { status, stdout, stderr, error } = spawnSync(
    process.execPath,
    [script, ...args],
    {
      encoding: "utf-8",
      timeout: 15_000,
    }
  );
  assert.ifError(error);
  assert.equal(status, code, stderr);
  assert.doesNotMatch(
    stdout + stderr,
    /private(?!_fixture_found)|sha256|photos-[A-Za-z0-9]{6}/u
  );
  if (code === 2) {
    assert.equal(stdout, "");
    assert.match(stderr, /error:/u);
    return null;
  }
  assert.equal(stderr, "");
  return JSON.parse(stdout);
};
