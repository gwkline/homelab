// Bare `npx playwright test` from this folder runs the e2e suites
// under e2e/ — without this config it would discover the Vitest unit
// tests instead (PN-09's parity suite rides the same command as the
// shots harness's own invocations).
import { defineConfig } from "playwright/test";

// Playwright entry configs are loaded as the default export.
// slop: entry configs are loaded as the default export
export default defineConfig({
  testDir: "e2e",
});
