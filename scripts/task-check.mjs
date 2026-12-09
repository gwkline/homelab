#!/usr/bin/env node
// Task checker (SP-05): the only definition of a task passing.
//
//   node scripts/task-check.mjs <task-id>
//
// Checks, in order:
//   1. the task exists in swarm/tasks.json;
//   2. nothing outside the task's `owns` paths changed since it
//      forked from the target branch;
//   3. the changed files are formatted and lint-clean;
//   4. every workspace the task touches typechecks;
//   5. every workspace the task touches passes its tests.
//
// The orchestrator runs this itself and never takes a worker's word.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const TASKS = JSON.parse(readFileSync(path.join(ROOT, "swarm/tasks.json")));

const [taskId] = process.argv.slice(2);
if (taskId === undefined) {
  console.error("usage: node scripts/task-check.mjs <task-id>");
  process.exit(2);
}
const task = TASKS.find((t) => t.id === taskId);
if (task === undefined) {
  console.error(`task-check: unknown task ${taskId}`);
  process.exit(2);
}

const run = (cmd, args, options = {}) =>
  execFileSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });

// The worker's own commits since forking from the target branch.
const fork = run("git", [
  "merge-base",
  "HEAD",
  "origin/effect-v4-rebuild",
]).trim();
const changed = run("git", ["diff", "--name-only", "--diff-filter=ACMRT", fork])
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line !== "");
const uncommitted = run("git", ["status", "--porcelain"])
  .split("\n")
  // Porcelain is "XY path": two status columns, one space. Trimming
  // first would eat the space and the path's first letter.
  .map((line) => line.slice(3).trim())
  .filter((line) => line !== "");
const touched = [...new Set([...changed, ...uncommitted])];

const failures = [];

// owns entries may be globs: `folder/**` for whole trees, `*.spec.ts`
// for named shapes. Matched with a plain segment walker so no glob
// library is needed.
const ownsPath = (file, owns) => {
  for (const pattern of owns.split(" ")) {
    if (pattern === "(none)" || pattern === "(read-only)") {
      continue;
    }
    const patternParts = pattern.split("/");
    const fileParts = file.split("/");
    let ok = true;
    for (const [i, part] of patternParts.entries()) {
      if (part === "**") {
        return true;
      }
      if (fileParts[i] !== part && part !== "*") {
        ok = false;
        break;
      }
    }
    if (ok && patternParts.length <= fileParts.length) {
      return true;
    }
  }
  return false;
};

const outside = touched.filter((file) => !ownsPath(file, task.owns));
if (outside.length > 0) {
  failures.push(
    `files changed outside ${taskId}'s owns:\n    ${outside.join("\n    ")}`
  );
}

// oxfmt owns these shapes; shell scripts, YAML and Dockerfiles belong
// to shellcheck, actionlint and hadolint in scripts/verify.sh instead.
const oxfmtHandles = /\.(?:m?[jt]sx?|json|css|md)$/u;
if (touched.length > 0) {
  const formattable = touched.filter((f) => oxfmtHandles.test(f));
  // Format: only the files this task touched.
  try {
    if (formattable.length > 0) {
      run("npx", ["oxfmt", "--check", ...formattable]);
    }
  } catch {
    failures.push(`oxfmt: formatting issues in the task's files`);
  }
  // Lint: repo-wide; the branch was green when the task forked, so any
  // finding is this task's. The slop gate is part of lint, so it runs
  // here too — CL-27 passed task-check with a 455-line file because
  // only ultracite ran, and the repo gate caught it at merge.
  try {
    run("npx", ["ultracite", "check"]);
    run("node", [path.join(ROOT, "scripts/ts-slop.mjs")]);
  } catch (error) {
    failures.push(`lint gates: ${String(error.stdout ?? "").trim()}`);
  }
}

// The workspaces this task touches, by leading path segments.
const workspaceOf = (file) => {
  const parts = file.split("/");
  if (parts[0] === "apps" && parts[1] === "console") {
    return "apps/console";
  }
  if (parts[0] === "apps") {
    return `${parts[0]}/${parts[1]}`;
  }
  return `${parts[0]}/${parts[1]}`;
};
const workspaces = [
  ...new Set(
    touched
      .filter((f) => !f.startsWith("docs/") && !f.startsWith("scripts/"))
      .filter((f) =>
        existsSync(path.join(ROOT, workspaceOf(f), "package.json"))
      )
      .map(workspaceOf)
  ),
];
for (const workspace of workspaces) {
  try {
    run("npm", ["--prefix", path.join(ROOT, workspace), "run", "typecheck"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    failures.push(`typecheck: failing in ${workspace}`);
  }
  try {
    run("npm", ["--prefix", path.join(ROOT, workspace), "run", "test"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    failures.push(`tests: failing in ${workspace}`);
  }
}

if (failures.length > 0) {
  console.error(`task-check: ${taskId} FAILS`);
  for (const failure of failures) {
    console.error(`  ${failure}`);
  }
  process.exit(1);
}
console.log(
  `task-check: ${taskId} passes (${touched.length} files, ` +
    `${workspaces.length} workspace(s))`
);
