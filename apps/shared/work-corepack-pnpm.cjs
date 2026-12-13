#!/usr/bin/env node
// Installed at Corepack's pnpm entrypoint; cover even project-local symlinks.
// The original is kept beside this file so Corepack's relative requires work.
const { createRequire } = require("node:module");
const path = require("node:path");

const original = path.join(__dirname, "pnpm-corepack-original.js");
const isWork =
  process.env.WORK_RESOURCE_GUARD === "1" &&
  process.env.WORK_RESOURCE_SCOPE === "work";

if (isWork) {
  if (typeof process.execve !== "function") {
    console.error("[work-resource-guard] execve unavailable; refusing pnpm");
    process.exit(75);
  }
  // execve preserves argv, cwd, signals and the existing shared build lock.
  try {
    process.execve(
      "/usr/bin/python3",
      [
        "/usr/bin/python3",
        "/usr/local/lib/work_resource_guard.py",
        "build",
        "--tool",
        "pnpm",
        "--",
        original,
        ...process.argv.slice(2),
      ],
      process.env
    );
  } catch {
    console.error(
      "[work-resource-guard] cannot start pnpm guard; refusing work"
    );
    process.exit(75);
  }
} else {
  // Personal and unguarded callers execute the original in-process, unchanged.
  createRequire(__filename)(original);
}
