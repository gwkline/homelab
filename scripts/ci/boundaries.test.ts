import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

import { checkBoundaries } from "./boundaries.ts";

test("boundaries check reports missing fixtures, verifies marked imports and enforces repo policy", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "boundary-gate-test-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const write = (file: string, source: string) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, source);
  };
  const check = checkBoundaries(root).pipe(Effect.provide(NodeServices.layer));
  return Effect.runPromise(
    Effect.gen(function* verifyFixtures() {
      assert.deepEqual(yield* check, [
        "fixture set missing: scripts/boundaries-fixtures",
      ]);

      const fixture = "scripts/boundaries-fixtures/packages/domain/dynamic.ts";
      write(
        fixture,
        "// violation: dynamic imports are checked\nimport('@homelab/api');\n"
      );
      write(
        "packages/domain/valid.ts",
        "export * from '@homelab/domain/test';\n"
      );
      assert.deepEqual(yield* check, []);

      write(
        fixture,
        "// violation: dynamic imports are checked\nimport('effect');\n"
      );
      write("packages/domain/leak.ts", "export * from '../api';\n");
      assert.deepEqual(yield* check, [
        `fixture not caught: ${fixture} (dynamic imports are checked)`,
        "packages/domain/leak.ts: boundary: relative import escapes packages/domain: ../api",
      ]);
    })
  );
});
