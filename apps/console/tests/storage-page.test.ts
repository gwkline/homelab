import type { StorageTrendSeries, StorageVolume } from "@homelab/api/storage";
import { assert, it } from "vitest";

import { trendMessageOf } from "../web/src/storage/storage-format.ts";
import {
  fastestChangeOf,
  filterVolumes,
  sortVolumes,
} from "../web/src/storage/storage-page-def.ts";

const volume = (
  namespace: string,
  claim: string,
  nodes: readonly string[]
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

const trend = (
  namespace: string,
  claim: string,
  node: string,
  first: number,
  last: number
): StorageTrendSeries => ({
  namespace,
  claim,
  node,
  points: [
    { at: 1000, value: first },
    { at: 2000, value: last },
  ],
});

it("keeps duplicate claim names namespaced and node scoped", () => {
  const agents = volume("agents", "data", ["node-a", "node-b"]);
  const database = volume("database", "data", ["node-a"]);
  const trends = [
    trend("agents", "data", "node-a", 100, 500),
    trend("agents", "data", "node-b", 100, 200),
    trend("database", "data", "node-a", 1000, 1100),
  ];

  assert.equal(fastestChangeOf(agents, trends)?.series.node, "node-a");
  assert.equal(fastestChangeOf(agents, trends, "node-b")?.change.bytes, 100);
  assert.equal(fastestChangeOf(database, trends)?.change.bytes, 100);
  assert.deepEqual(
    filterVolumes([agents, database], "", "database", "node-a"),
    [database]
  );
  assert.deepEqual(
    sortVolumes([database, agents], "growth", "desc", trends, "node-b"),
    [agents, database]
  );
});

it("sorts unavailable growth after observed change without inventing zero", () => {
  const known = volume("agents", "known", ["node-a"]);
  const unknown = volume("agents", "unknown", ["node-a"]);
  const sorted = sortVolumes([unknown, known], "growth", "desc", [
    trend("agents", "known", "node-a", 10, 20),
  ]);
  assert.deepEqual(sorted, [known, unknown]);
  assert.equal(fastestChangeOf(unknown, []), undefined);
});

it("marks retained changes as stale and keeps missing samples distinct", () => {
  const trends = {
    queriedAt: "2026-12-10T11:00:00Z",
    range: "6h",
    series: [],
    state: "empty",
  } as const;
  assert.match(
    trendMessageOf(trends, "down"),
    /Stale range comparison.*last queried/u
  );
  assert.equal(
    trendMessageOf(trends, "live"),
    "No range samples were returned."
  );
  assert.match(
    trendMessageOf({ ...trends, state: "partial" }, "live"),
    /Some changes are unavailable/u
  );
});
