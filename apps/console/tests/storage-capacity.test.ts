import type { StorageVolume } from "@homelab/api/storage";
import { assert, it } from "vitest";

import { summarizeMachineVolumes } from "../web/src/storage/machine-volumes.ts";
import { analyzeSharedDisks } from "../web/src/storage/shared-disk.ts";

const volume = (
  namespace: string,
  claim: string,
  nodes: readonly (string | null)[]
): StorageVolume => ({
  namespace,
  claim,
  observations: nodes.map((node) => ({
    available: { _tag: "observed", value: 400 },
    capacity: { _tag: "observed", value: 1000 },
    growthBytes24h: { _tag: "missing" },
    lastObservedAt: { _tag: "observed", value: 1_700_000_000 },
    node,
    used: { _tag: "observed", value: 600 },
  })),
});

it("counts shared disk readings once and adds separately reported capacity", () => {
  const a = volume("agents", "a", ["node-a"]);
  const b = volume("agents", "b", ["node-a"]);
  const separate: StorageVolume = {
    ...a,
    claim: "separate",
    observations: a.observations.map((observation) => ({
      ...observation,
      available: { _tag: "observed", value: 200 },
      capacity: { _tag: "observed", value: 200 },
      used: { _tag: "observed", value: 0 },
    })),
  };
  const volumes = [a, b, separate];
  const shared = analyzeSharedDisks(volumes, "node-a");

  assert.deepEqual(summarizeMachineVolumes(volumes, "node-a", shared), {
    available: 600,
    capacity: 1200,
    percent: 50,
    used: 600,
  });
  assert.deepEqual(summarizeMachineVolumes([b], "node-a", shared), {
    available: 400,
    capacity: 1000,
    percent: 60,
    used: 600,
  });
});

it("keeps missing or invalid readings unknown instead of inventing free space", () => {
  const a = volume("agents", "a", ["node-a"]);
  const incomplete: StorageVolume = {
    ...a,
    claim: "partial",
    observations: a.observations.map((observation) => ({
      ...observation,
      available: { _tag: "failed" },
      used: { _tag: "missing" },
    })),
  };
  const volumes = [a, incomplete];

  assert.deepEqual(
    summarizeMachineVolumes(
      volumes,
      "node-a",
      analyzeSharedDisks(volumes, "node-a")
    ),
    {
      available: undefined,
      capacity: 2000,
      percent: undefined,
      used: undefined,
    }
  );
});
