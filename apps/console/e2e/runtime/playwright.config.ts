import { defineConfig } from "playwright/test";

// slop: Playwright loads its config as the default export
export default defineConfig({
  expect: { timeout: 15_000 },
  fullyParallel: false,
  reporter: "list",
  testDir: ".",
  testMatch: "*.spec.ts",
  timeout: 60_000,
  use: { browserName: "chromium" },
  workers: 1,
});
