// @effect-diagnostics asyncFunction:off
import nodePath from "node:path";

import { BaseSequencer } from "vitest/node";
import type { TestSpecification } from "vitest/node";

// Longest first, each pinned to a CI shard. Shard 1 also runs the native
// suites, so it takes less of the list. Only shard 2 has the classifier's
// Python dependencies in a full run.
export const slowFiles = [
  { file: "apps/factory/orchestrator/tests/runtime.test.ts", shard: 1 },
  { file: "apps/factory/security/tests/entrypoint.test.ts", shard: 2 },
  { file: "packages/domain/tests/factory-reclaimer.test.mjs", shard: 2 },
  { file: "deploy/email-classifier/src/gpu-proxy.test.ts", shard: 2 },
  { file: "tools/workspace/tests/run-job.test.ts", shard: 2 },
  { file: "models/gavin-voice/tests/reporters.test.ts", shard: 2 },
  { file: "tools/failover-drill/tests/failover-drill.test.ts", shard: 2 },
  { file: "deploy/email-classifier/src/worker.test.ts", shard: 2 },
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
