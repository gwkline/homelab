// @effect-diagnostics asyncFunction:off
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import type { TestSpecification, Vitest } from "vitest/node";

import { SlowFirstSequencer, slowFiles } from "./vitest-sequencer.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const classifierTests = [
  "deploy/email-classifier/src/gpu-proxy.test.ts",
  "deploy/email-classifier/src/worker.test.ts",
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

test("every pinned slow file exists", () => {
  for (const { file } of slowFiles) {
    assert.ok(existsSync(`${root}${file}`), `${file} is missing`);
  }
});

test("the two shards partition the files, with the classifier tests in shard 2", async () => {
  const first = ids(await sequencer(1).shard(specs));
  const second = ids(await sequencer(2).shard(specs));
  assert.deepEqual([...first, ...second].toSorted(), ids(specs).toSorted());
  for (const file of classifierTests) {
    assert.ok(!first.includes(file));
    assert.ok(second.includes(file));
  }
});

test("slow files start first, longest first", async () => {
  // oxlint-disable-next-line unicorn/no-array-sort -- Vitest API, not Array#sort
  const sorted = ids(await sequencer(1).sort(specs));
  assert.deepEqual(
    sorted.slice(0, slowFiles.length),
    slowFiles.map(({ file }) => file)
  );
});
