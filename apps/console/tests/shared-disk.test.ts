import type { StorageObservation, StorageVolume } from "@homelab/api/storage";
import { assert, it } from "vitest";

import { analyzeSharedDisks } from "../web/src/storage/shared-disk.ts";

const MiB = 1024 * 1024;
const observed = (value: number) => ({ _tag: "observed" as const, value });
const volume = (
  claim: string,
  observation: Partial<StorageObservation> = {}
): StorageVolume => ({
  claim,
  namespace: "app",
  observations: [
    {
      available: observed(400 * MiB),
      capacity: observed(1000 * MiB),
      growthBytes24h: { _tag: "missing" },
      lastObservedAt: { _tag: "missing" },
      node: "node-a",
      used: observed(600 * MiB),
      ...observation,
    },
  ],
});

it("groups duplicate host readings with identical usage", () => {
  const volumes = [volume("one"), volume("two")];
  const { byVolume, groups } = analyzeSharedDisks(volumes);
  assert.lengthOf(groups, 1);
  assert.include(groups[0], {
    count: 2,
    duplicateUsage: true,
    node: "node-a",
  });
  assert.deepEqual(groups[0]?.volumes, volumes);
  assert.equal(byVolume.get("app/one"), byVolume.get("app/two"));
});

it("groups capacity without treating distinct or unavailable usage as duplicate", () => {
  for (const used of [observed(100 * MiB), { _tag: "failed" }] as const) {
    const { byVolume, groups } = analyzeSharedDisks([
      volume("one"),
      volume("two", { used }),
    ]);
    assert.lengthOf(groups, 1);
    assert.isFalse(byVolume.get("app/two")?.duplicateUsage);
  }
});

it("does not group empty inputs, singletons, or identical readings across nodes", () => {
  const one = volume("one");
  for (const volumes of [[], [one], [one, volume("two", { node: "node-b" })]]) {
    const { byVolume, groups } = analyzeSharedDisks(volumes);
    assert.isEmpty(groups);
    assert.equal(byVolume.size, 0);
  }
});

it("requires a known node, matching positive capacity, and comparable available bytes", () => {
  const one = volume("one");
  for (const reading of [
    { node: null },
    { available: { _tag: "missing" } },
    { capacity: { _tag: "failed" } },
    { capacity: observed(0) },
    { capacity: observed(1001 * MiB) },
    { available: observed(465 * MiB) },
  ] as const) {
    assert.isEmpty(analyzeSharedDisks([one, volume("two", reading)]).groups);
  }
});

it("uses the larger tolerance and does not chain together nonmatching readings", () => {
  const capacity = observed(10_000 * MiB);
  const volumes = [
    volume("one", { capacity }),
    volume("two", {
      available: observed(500 * MiB),
      capacity,
      used: observed(700 * MiB),
    }),
    volume("three", { available: observed(600 * MiB), capacity }),
  ];
  const { byVolume, groups } = analyzeSharedDisks(volumes);
  assert.lengthOf(groups, 1);
  assert.isTrue(byVolume.get("app/two")?.duplicateUsage);
  assert.isFalse(byVolume.has("app/three"));
});

it("uses the selected observation when scoped to a node", () => {
  const one = volume("one");
  const two = volume("two", { node: "node-b" });
  const other = volume("one", { node: "node-b", used: observed(10 * MiB) });
  const volumes = [
    { ...one, observations: [...one.observations, ...other.observations] },
    two,
  ];
  assert.isEmpty(analyzeSharedDisks(volumes).groups);
  assert.isFalse(
    analyzeSharedDisks(volumes, "node-b").byVolume.get("app/one")
      ?.duplicateUsage
  );
});
