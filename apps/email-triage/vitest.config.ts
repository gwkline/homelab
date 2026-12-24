import { configDefaults, defineConfig } from "vitest/config";

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude],
    include: ["test/**/*.test.ts"],
    name: "@homelab/email-triage",
  },
});
