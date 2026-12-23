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

type FixtureCommand =
  | "inventory"
  | "recovery"
  | "pilot"
  | "history"
  | "publish";

export const invokeFixtureCli = (command: FixtureCommand, ...args: string[]) =>
  spawnSync(
    process.execPath,
    [
      fileURLToPath(
        new URL(`../dist/fixtures/${command}.mjs`, import.meta.url)
      ),
      ...args,
    ],
    {
      encoding: "utf-8",
      timeout: 15_000,
    }
  );

export const cli = (
  command: "inventory" | "recovery" | "pilot",
  code: number,
  ...args: string[]
) => {
  const { status, stdout, stderr, error } = invokeFixtureCli(command, ...args);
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
