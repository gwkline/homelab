// Vitest's own config: roots the test run at the tool.
import { defineConfig } from "vitest/config";

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
  },
});
