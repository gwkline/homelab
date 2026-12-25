import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, it } from "@effect/vitest";

it("Oxlint reports floating promises through its type-aware configuration", (t) => {
  const root = path.join(import.meta.dirname, "../..");
  const temp = mkdtempSync(path.join(tmpdir(), "oxlint-test-"));
  t.onTestFinished(() => rmSync(temp, { force: true, recursive: true }));
  const source = path.join(temp, "floating.ts");
  writeFileSync(
    path.join(temp, "tsconfig.json"),
    '{"compilerOptions":{"target":"ESNext","strict":true}}'
  );
  writeFileSync(source, "Promise.resolve(1);\n");

  const result = spawnSync(
    process.execPath,
    [path.join(root, "node_modules/oxlint/bin/oxlint"), source],
    { cwd: root, encoding: "utf-8" }
  );

  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("typescript(no-floating-promises)");
});
