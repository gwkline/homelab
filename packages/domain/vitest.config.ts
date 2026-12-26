import { defineConfig } from "vitest/config";

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  test: {
    // Most of an isolated run is re-importing effect for each file.
    isolate: false,
  },
});
