import { defineConfig } from "vitest/config";

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    name: "@homelab/work-ssd-headroom",
  },
});
