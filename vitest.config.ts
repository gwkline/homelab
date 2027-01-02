import { defineConfig } from "vitest/config";

import { SlowFirstSequencer } from "./scripts/ci/vitest-sequencer.ts";

// slop: vitest entry configs are loaded as the default export
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          include: [
            "scripts/ci/*.test.ts",
            "tools/postgres-ops/src/pitr-drill.test.ts",
          ],
          name: "ci-scripts",
        },
      },
      "apps/backup-alerts",
      "apps/email-triage",
      "apps/work-ssd-headroom",
      "apps/hermes/vitest.config.ts",
      "apps/knowledge",
      "apps/knowledge-embedder",
      "apps/write-like-gavin",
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
      "packages/model-eval",
      "packages/personal-tasks",
      "packages/personal-tracker",
      "packages/pg",
      "packages/process",
      "packages/telemetry",
      "packages/victoriametrics",
      "models/factory",
      "models/gavin-review",
      "models/gavin-voice",
      "apps/console/vitest.config.ts",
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
