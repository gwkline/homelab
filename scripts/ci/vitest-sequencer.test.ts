// @effect-diagnostics asyncFunction:off
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, it } from "@effect/vitest";
import type { TestSpecification, Vitest } from "vitest/node";

import { SlowFirstSequencer, slowFiles } from "./vitest-sequencer.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const classifierTests = [
  "deploy/email-classifier/src/gpu-proxy.test.ts",
  "deploy/email-classifier/src/upgrade-venv.test.ts",
  "deploy/email-classifier/src/worker.test.ts",
];
const binarySmokeTests = [
  "apps/knowledge/tests/retrieval/boot-order.test.ts",
  "apps/knowledge-embedder/tests/embed-smoke.test.ts",
];
const others = Array.from(
  { length: 9 },
  (_, index) => `other-${index}.test.ts`
);
const specs = [...others, ...slowFiles.map(({ file }) => file)].map(
  (file) =>
    ({
      moduleId: `${root}${file}`,
      project: {
        config: { isolate: true, sequence: { groupOrder: 0 } },
        name: "p",
      },
    }) as unknown as TestSpecification
);
const sequencer = (index: number) =>
  new SlowFirstSequencer({
    cache: { getTestSpecificationResult: () => null },
    config: { root, shard: { count: 2, index } },
  } as unknown as Vitest);
const ids = (files: TestSpecification[]) =>
  files.map((spec) => spec.moduleId.slice(root.length));

it("every pinned slow file exists", () => {
  for (const { file } of slowFiles) {
    expect(existsSync(`${root}${file}`), `${file} is missing`).toBeTruthy();
  }
});

it("partitions files with the binary smoke tests on shard 1 and classifier tests on shard 2", async () => {
  const first = ids(await sequencer(1).shard(specs));
  const second = ids(await sequencer(2).shard(specs));
  expect([...first, ...second].toSorted()).toStrictEqual(ids(specs).toSorted());
  for (const file of classifierTests) {
    expect(first).not.toContain(file);
    expect(second).toContain(file);
  }
  for (const file of binarySmokeTests) {
    expect(first).toContain(file);
    expect(second).not.toContain(file);
  }
});

it("slow files start first in priority order", async () => {
  // oxlint-disable-next-line unicorn/no-array-sort -- Vitest API, not Array#sort
  const sorted = ids(await sequencer(1).sort(specs));
  expect(sorted.slice(0, slowFiles.length)).toStrictEqual(
    slowFiles.map(({ file }) => file)
  );
});

it("starts the expensive fixture on each shard ahead of unpinned files", async () => {
  const first = sequencer(1);
  const second = sequencer(2);
  // oxlint-disable-next-line unicorn/no-array-sort -- Vitest API, not Array#sort
  expect(ids(await first.sort(await first.shard(specs)))[0]).toBe(
    "tools/apps-iac/tests/stack.test.ts"
  );
  // oxlint-disable-next-line unicorn/no-array-sort -- Vitest API, not Array#sort
  expect(ids(await second.sort(await second.shard(specs)))[0]).toBe(
    "apps/shared/tests/work-resource-guard.test.ts"
  );
});

it("starts the workspace-scope fixture second on shard 2", async () => {
  const file = "scripts/ci/ci-workspaces.test.ts";
  const second = sequencer(2);
  expect(ids(await sequencer(1).shard(specs))).not.toContain(file);
  // oxlint-disable-next-line unicorn/no-array-sort -- Vitest API, not Array#sort
  const sorted = ids(await second.sort(await second.shard(specs)));
  expect(sorted[1]).toBe(file);
});

it("starts the security invariants fixture second on shard 1", async () => {
  const file = "tools/apps-iac/tests/security-invariants.test.ts";
  const first = sequencer(1);
  expect(ids(await sequencer(2).shard(specs))).not.toContain(file);
  // oxlint-disable-next-line unicorn/no-array-sort -- Vitest API, not Array#sort
  const sorted = ids(await first.sort(await first.shard(specs)));
  expect(sorted[1]).toBe(file);
});
