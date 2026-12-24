import { spawnSync } from "node:child_process";
import path from "node:path";

import { expect, it } from "@effect/vitest";

import { ownsPath, touchedPaths } from "./task-check.ts";

it("task check combines committed and uncommitted paths without duplicates", () => {
  expect(
    touchedPaths(
      "apps/a/index.ts\nREADME.md\n",
      " M README.md\n?? scripts/ci/\n"
    )
  ).toStrictEqual(["apps/a/index.ts", "README.md", "scripts/ci/"]);
  expect(touchedPaths("", "")).toStrictEqual([]);
});

it("task check preserves path segment ownership and rejects read-only entries", () => {
  expect(ownsPath("apps/a/src/a.ts", "apps/*/src/**")).toBe(true);
  expect(ownsPath("apps/a/test/a.ts", "apps/*/src/**")).toBe(false);
  expect(ownsPath("apps/a/src/a.ts", "(none) (read-only)")).toBe(false);
});

it("task check reports missing and unknown task ids on stderr with exit 2", () => {
  const entry = path.join(import.meta.dirname, "task-check.ts");
  const usage = spawnSync(process.execPath, [entry], { encoding: "utf-8" });
  expect(usage.status).toBe(2);
  expect(usage.stdout).toBe("");
  expect(usage.stderr).toBe("usage: node scripts/ci/task-check.ts <task-id>\n");
  const unknown = spawnSync(process.execPath, [entry, "invalid-task-id"], {
    encoding: "utf-8",
  });
  expect(unknown.status).toBe(2);
  expect(unknown.stdout).toBe("");
  expect(unknown.stderr).toBe("task-check: unknown task invalid-task-id\n");
});
