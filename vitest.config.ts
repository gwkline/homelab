import { defineConfig } from "vitest/config";

import { SlowFirstSequencer } from "./scripts/ci/vitest-sequencer.ts";

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          include: ["scripts/ci/*.test.ts"],
          name: "ci-scripts",
        },
      },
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
      {
        test: {
          include: [
            "apps/factory/worker/tests/context-eval.test.ts",
            "apps/factory/worker/tests/prepare.test.ts",
          ],
          name: "factory-worker",
        },
      },
      {
        test: {
          include: ["apps/shared/tests/*.test.ts"],
          name: "shared",
        },
      },
      "tools/apps-iac",
      "tools/bootstrap-iac",
      "tools/egress-smoke",
      "tools/failover-drill",
      "tools/fetch-pinned",
      "tools/host-ops",
      "tools/new-job/vitest.config.ts",
      "tools/workspace",
    ],
    sequence: { sequencer: SlowFirstSequencer },
  },
});
