// @effect-diagnostics asyncFunction:off
import nodePath from "node:path";

import { BaseSequencer } from "vitest/node";
import type { TestSpecification } from "vitest/node";

// Start the expensive files early. Only shard 2 has the classifier's Python
// dependencies in a full run.
export const slowFiles = [
  { file: "apps/shared/tests/work-resource-guard.test.ts", shard: 2 },
  { file: "scripts/ci/ci-workspaces.test.ts", shard: 2 },
  { file: "tools/apps-iac/tests/stack.test.ts", shard: 1 },
  { file: "tools/apps-iac/tests/security-invariants.test.ts", shard: 1 },
  { file: "models/gavin-voice/tests/eval-diff.test.ts", shard: 1 },
  { file: "tools/bootstrap-iac/tests/stack.test.ts", shard: 2 },
  { file: "tools/apps-iac/tests/chaos-durability.test.ts", shard: 2 },
  { file: "tools/apps-iac/tests/disaster-recovery.test.ts", shard: 1 },
  { file: "tools/failover-drill/tests/failover-drill.test.ts", shard: 1 },
  { file: "models/gavin-voice/tests/reporters.test.ts", shard: 1 },
  { file: "tools/failover-drill/tests/maintenance.test.ts", shard: 1 },
  { file: "tools/workspace/tests/run-job.test.ts", shard: 1 },
  { file: "apps/knowledge/tests/eval/cli.test.ts", shard: 1 },
  { file: "tools/host-ops/tests/longhorn.test.ts", shard: 2 },
  { file: "models/gavin-voice/tests/corpus-tools.test.ts", shard: 1 },
  { file: "apps/knowledge/tests/git-source.test.ts", shard: 2 },
  { file: "tools/host-ops/tests/api-endpoint.test.ts", shard: 1 },
  { file: "tools/apps-iac/tests/verify.test.ts", shard: 1 },
  { file: "tools/apps-iac/tests/durability.test.ts", shard: 1 },
  { file: "deploy/work-docker-vm/tests/backup.test.ts", shard: 2 },
  { file: "tools/egress-smoke/tests/bundle.test.ts", shard: 2 },
  { file: "apps/hermes/tests/boot.test.ts", shard: 2 },
  { file: "deploy/policies/tests/egress-canary.test.ts", shard: 2 },
  { file: "apps/knowledge/src/ingest/pipeline.test.ts", shard: 2 },
  { file: "apps/knowledge/tests/retrieval/boot-order.test.ts", shard: 1 },
  { file: "apps/knowledge-embedder/tests/embed-smoke.test.ts", shard: 1 },
  { file: "tools/t3code/tests/workspace-cli.test.ts", shard: 1 },
  { file: "tools/t3code/tests/agent-state.test.ts", shard: 2 },
  { file: "tools/t3code/tests/docker-port-client.test.ts", shard: 1 },
  { file: "deploy/email-classifier/src/gpu-proxy.test.ts", shard: 2 },
  { file: "deploy/email-classifier/src/worker.test.ts", shard: 2 },
  { file: "deploy/email-classifier/src/upgrade-venv.test.ts", shard: 2 },
];

// Vitest orders uncached files by project name, which starts whichever slow
// file sorts late at the tail of the run.
export class SlowFirstSequencer extends BaseSequencer {
  private rank(spec: TestSpecification) {
    const file = nodePath.relative(this.ctx.config.root, spec.moduleId);
    return slowFiles.findIndex((slow) => slow.file === file);
  }

  override async shard(files: TestSpecification[]) {
    const { shard } = this.ctx.config;
    if (!shard) {
      return files;
    }
    const pinned = files.filter((spec) => {
      const slow = slowFiles[this.rank(spec)];
      return slow && (slow.shard - 1) % shard.count === shard.index - 1;
    });
    const rest = await super.shard(
      files.filter((spec) => this.rank(spec) === -1)
    );
    return [...pinned, ...rest];
  }

  override async sort(files: TestSpecification[]) {
    const position = (spec: TestSpecification) => {
      const rank = this.rank(spec);
      return rank === -1 ? slowFiles.length : rank;
    };
    // oxlint-disable-next-line unicorn/no-array-sort -- Vitest API, not Array#sort
    const sorted = await super.sort(files);
    return sorted.toSorted((a, b) => position(a) - position(b));
  }
}
