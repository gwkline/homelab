import { tmpdir } from "node:os";
import path from "node:path";

import { defineConfig } from "playwright/test";

// slop: Playwright loads its config as the default export
export default defineConfig({
  expect: { timeout: 10_000 },
  fullyParallel: false,
  globalSetup: "../parity/global-setup.ts",
  outputDir: path.join(tmpdir(), "console-overview-results"),
  reporter: "list",
  testDir: import.meta.dirname,
  testMatch: "*.spec.ts",
  timeout: 30_000,
  workers: 1,
});
