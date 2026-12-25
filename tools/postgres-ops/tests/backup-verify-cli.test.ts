import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

it("runs the verifier when invoked through its documented Node command", () => {
  const entry = fileURLToPath(
    new URL("../src/backup-verify.ts", import.meta.url)
  );
  const result = spawnSync(process.execPath, [entry], {
    encoding: "utf-8",
    env: { ...process.env, PG_DATABASE: "knowledge", RESTORE_DB: "knowledge" },
    timeout: 10_000,
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("FAIL: RESTORE_DB must be a distinct");
}, 15_000);
