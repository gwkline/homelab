// Vitest's own config: the app's tests live outside the web root the
// dev server uses, so they need a config that roots at the package.
import { defineConfig } from "vitest/config";

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  test: {
    environment: "node",
    include: [
      "tests/**/*.test.ts",
      "server/src/feeds/**/*.test.ts",
      "e2e/runtime/context.test.ts",
      "perf/**/*.test.ts",
    ],
    // Most of an isolated run is re-importing effect for each file.
    isolate: false,
  },
});
