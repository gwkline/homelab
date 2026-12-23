import { defineConfig } from "vitest/config";

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  test: {
    projects: [
      "packages/api",
      "packages/config",
      "packages/design",
      "packages/domain",
      "packages/fixtures",
      "packages/k8s",
      "packages/knowledge-client",
      "packages/pg",
      "packages/process",
      "packages/telemetry",
      "packages/victoriametrics",
      "models/gavin-voice",
      "apps/console/vitest.config.ts",
      "apps/factory/orchestrator",
      "tools/egress-smoke",
      "tools/failover-drill",
      "tools/new-job/vitest.config.ts",
    ],
  },
});
