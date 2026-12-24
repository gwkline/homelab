import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

import { ownsPath, touchedPaths } from "./task-check.ts";

test("task check combines committed and uncommitted paths without duplicates", () => {
  assert.deepEqual(
    touchedPaths(
      "apps/a/index.ts\nREADME.md\n",
      " M README.md\n?? scripts/ci/\n"
    ),
    ["apps/a/index.ts", "README.md", "scripts/ci/"]
  );
  assert.deepEqual(touchedPaths("", ""), []);
});

test("task check preserves path segment ownership and rejects read-only entries", () => {
  assert.equal(ownsPath("apps/a/src/a.ts", "apps/*/src/**"), true);
  assert.equal(ownsPath("apps/a/test/a.ts", "apps/*/src/**"), false);
  assert.equal(ownsPath("apps/a/src/a.ts", "(none) (read-only)"), false);
});

test("task check reports missing and unknown task ids on stderr with exit 2", () => {
  const entry = path.join(import.meta.dirname, "task-check.ts");
  const usage = spawnSync(process.execPath, [entry], { encoding: "utf-8" });
  assert.equal(usage.status, 2);
  assert.equal(usage.stdout, "");
  assert.equal(
    usage.stderr,
    "usage: node scripts/ci/task-check.ts <task-id>\n"
  );
  const unknown = spawnSync(process.execPath, [entry, "invalid-task-id"], {
    encoding: "utf-8",
  });
  assert.equal(unknown.status, 2);
  assert.equal(unknown.stdout, "");
  assert.equal(unknown.stderr, "task-check: unknown task invalid-task-id\n");
});
