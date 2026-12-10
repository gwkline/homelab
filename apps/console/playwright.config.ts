// Bare `npx playwright test` from this folder runs the e2e suites
// under e2e/ — without this config it would discover the Vitest unit
// tests instead (PN-09's parity suite rides the same command as the
// shots harness's own invocations).
import { defineConfig } from "playwright/test";

export default defineConfig({
  testDir: "e2e",
});
