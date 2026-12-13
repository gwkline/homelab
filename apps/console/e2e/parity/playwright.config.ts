// The parity suite keeps its own config inside the folder it owns so the
// app's tsconfig, vitest config and page specs stay untouched. Run it
// from apps/console with:
//
//   npx playwright test --config e2e/parity/playwright.config.ts
import { tmpdir } from "node:os";
import path from "node:path";

import { defineConfig } from "playwright/test";

// slop: Playwright loads its config as the default export
export default defineConfig({
  expect: { timeout: 10_000 },
  // The suite is one ordered story against one fixture world, like the
  // old shell script: a parallel split would duplicate the boot and
  // race the walkthrough.
  fullyParallel: false,
  globalSetup: "./global-setup.ts",
  // Reports and traces go outside the checkout; a test run must never
  // leave files for the next task-check to mistake for changes.
  outputDir: path.join(tmpdir(), "console-parity-results"),
  reporter: "list",
  testDir: import.meta.dirname,
  testMatch: "*.spec.ts",
  timeout: 30_000,
  workers: 1,
});
