#!/usr/bin/env node
// Lockfile completeness gate (SP-07 follow-up, second lockfile
// incident): `npm ci --dry-run` proves the lockfile can install the
// ROOT package.json, but it does not flag a workspace package whose
// dependencies were added after the last `npm install` — the lock
// entry silently keeps the old set, local runs pass through hoisted
// resolution, and only CI's clean install fails. This script compares
// every workspace's package.json dependency sets against the
// lockfile's entry for that workspace, and fails on any difference.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";

const readJson = (file) => JSON.parse(readFileSync(file, "utf-8"));
const root = readJson("package.json");

const workspaces = root.workspaces.flatMap((pattern) => {
  if (!pattern.includes("*")) {
    return [pattern];
  }
  const dir = pattern.slice(0, pattern.indexOf("*"));
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter(
      (entry) =>
        statSync(path.join(dir, entry)).isDirectory() &&
        existsSync(path.join(dir, entry, "package.json"))
    )
    .map((entry) => dir + entry);
});

const lock = readJson("package-lock.json");
const failures = [];

for (const workspace of workspaces) {
  const pkg = readJson(path.join(workspace, "package.json"));
  const entry = lock.packages[workspace];
  if (entry === undefined) {
    failures.push(`${workspace}: no lockfile entry — run npm install`);
    continue;
  }
  // The export map is a contract the same install depends on: every
  // entry must point at a file that exists. A renamed or removed
  // target fails here, not three pages downstream.
  const exports = pkg.exports ?? {};
  for (const [specifier, target] of Object.entries(exports)) {
    if (typeof target !== "string") {
      failures.push(
        `${workspace}: export ${specifier} must map to one file path`
      );
      continue;
    }
    if (!existsSync(path.join(workspace, target))) {
      failures.push(
        `${workspace}: export ${specifier} points at ${target}, which does not exist`
      );
    }
  }
  for (const field of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
  ]) {
    const declared = pkg[field] ?? {};
    const locked = entry[field] ?? {};
    for (const name of Object.keys(declared)) {
      if (!(name in locked)) {
        failures.push(
          `${workspace}: ${field} ${name} is missing from package-lock.json — run npm install`
        );
      }
    }
    for (const name of Object.keys(locked)) {
      if (!(name in declared)) {
        failures.push(
          `${workspace}: lockfile lists ${name} under ${field} but package.json does not — run npm install`
        );
      }
    }
  }
}

if (failures.length > 0) {
  console.error("lock-sync: FAILED");
  for (const failure of failures) {
    console.error(`  ${failure}`);
  }
  process.exitCode = 1;
} else {
  console.error(`lock-sync: clean (${workspaces.length} workspaces checked)`);
}
