import { defineConfig } from "vitest/config";

import { SlowFirstSequencer } from "./scripts/ci/vitest-sequencer.ts";

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  test: {
    projects: [
      "apps/email-triage",
      "apps/factory/medic",
      "apps/factory/reviewer",
      "apps/factory/security",
      "apps/hermes/vitest.config.ts",
      "apps/knowledge/vitest.config.ts",
      "deploy/email-classifier",
      "deploy/image-policy",
      "deploy/work-docker-vm",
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
      "tools/apps-iac",
      "tools/bootstrap-iac",
      "tools/egress-smoke",
      "tools/failover-drill",
      "tools/host-ops",
      "tools/new-job/vitest.config.ts",
      "tools/workspace",
    ],
    sequence: { sequencer: SlowFirstSequencer },
  },
});
