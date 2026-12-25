import { defineConfig } from "vitest/config";

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  test: {
    include: ["{server,src,tests}/**/*.test.ts"],
  },
});
