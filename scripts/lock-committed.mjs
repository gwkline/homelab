#!/usr/bin/env node
// Lockfile committed-tree gate (the third lockfile incident's answer):
// every earlier guard read the WORKING tree, so a lockfile left out of
// a commit passed locally and failed only in CI's clean install. This
// gate checks out HEAD — the exact tree a push ships — in a throwaway
// worktree and runs the lockfile checks there. If the diff touches any
// package.json, the committed lock must be in sync and installable.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, stdio: "ignore" });

const changed = execFileSync(
  "git",
  ["diff", "--name-only", "origin/effect-v4-rebuild...HEAD"],
  { encoding: "utf-8" }
)
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line !== "" && line.endsWith("package.json"));

console.error(
  `lock-committed: ${changed.length === 0 ? "no package.json in the committed diff" : `${changed.length} package.json changed in the committed diff`}`
);

if (changed.length === 0) {
  process.exit(0);
}

const worktree = mkdtempSync(path.join(tmpdir(), "lock-committed-"));
const failures = [];
try {
  run("git", ["worktree", "add", "--detach", worktree, "HEAD"]);
  try {
    // The working-tree checks, run against the committed tree.
    run("node", [path.join(worktree, "scripts/lock-sync.mjs")], worktree);
    run("npm", ["ci", "--dry-run", "--no-audit", "--no-fund"], worktree);
  } catch {
    failures.push(
      "the committed lockfile is out of sync or not installable — the working tree cannot save a push"
    );
  }
} catch (error) {
  failures.push(`could not check out HEAD: ${String(error)}`);
} finally {
  try {
    run("git", ["worktree", "remove", "--force", worktree]);
  } catch {
    rmSync(worktree, { force: true, recursive: true });
  }
}

if (failures.length > 0) {
  console.error("lock-committed: FAILED");
  for (const failure of failures) {
    console.error(`  ${failure}`);
  }
  process.exit(1);
}
console.error("lock-committed: clean (checked out HEAD, not the working tree)");
