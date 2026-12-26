import type { StorageTrendSeries, StorageVolume } from "@homelab/api/storage";
import { assert, it } from "vitest";

import {
  groupVolumesByMachine,
  machineCapacityOf,
  paginateMachineVolumes,
  summarizeMachineVolumes,
} from "../web/src/storage/machine-volumes.ts";
import { analyzeSharedDisks } from "../web/src/storage/shared-disk.ts";
import {
  historySummary,
  trendMessageOf,
} from "../web/src/storage/storage-format.ts";
import {
  fastestChangeOf,
  filterVolumes,
  sortVolumes,
} from "../web/src/storage/storage-page-def.ts";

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

it("groups volumes on each observed machine and leaves unassigned volumes last", () => {
  const mobile = volume("agents", "data", ["node-b", "node-a", "node-a"]);
  const unassigned = volume("agents", "unknown", [null]);
  const unobserved = volume("agents", "missing", []);
  const volumes = [unassigned, mobile, unobserved];

  assert.deepEqual(groupVolumesByMachine(volumes), [
    ["node-a", [mobile]],
    ["node-b", [mobile]],
    [null, [unassigned, unobserved]],
  ]);
  assert.deepEqual(groupVolumesByMachine(volumes, "node-b"), [
    ["node-b", [mobile]],
  ]);
  assert.deepEqual(groupVolumesByMachine([], "node-a"), []);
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

it("paginates machine rows, including each assignment of a multi-machine volume", () => {
  const a = volume("agents", "a", ["node-a", "node-b"]);
  const b = volume("agents", "b", ["node-a"]);
  const unassigned = volume("agents", "unassigned", []);
  const groups = groupVolumesByMachine([unassigned, b, a]);
  const settings = { dir: "asc", size: 2, sort: "claim", trends: [] } as const;
  assert.deepEqual(paginateMachineVolumes(groups, { ...settings, page: 1 }), {
    end: 2,
    page: 1,
    pageCount: 2,
    start: 1,
    total: 4,
    visible: [
      ["node-a", [a]],
      ["node-b", [a]],
    ],
  });
  assert.deepEqual(paginateMachineVolumes(groups, { ...settings, page: 2 }), {
    end: 4,
    page: 2,
    pageCount: 2,
    start: 3,
    total: 4,
    visible: [
      ["node-a", [b]],
      [null, [unassigned]],
    ],
  });
  assert.deepEqual(paginateMachineVolumes([], { ...settings, page: 3 }), {
    end: 0,
    page: 1,
    pageCount: 1,
    start: 0,
    total: 0,
    visible: [],
  });
});

it("puts fuller machine rows on earlier pages without reordering machine headings", () => {
  const balanced = volume("agents", "balanced", ["node-a", "node-b"]);
  const fuller: StorageVolume = {
    ...balanced,
    claim: "fuller",
    observations: balanced.observations.map((reading) => ({
      ...reading,
      used: { _tag: "observed", value: reading.node === "node-b" ? 950 : 300 },
    })),
  };
  const groups = groupVolumesByMachine([balanced, fuller]);
  const settings = {
    dir: "desc",
    page: 1,
    sort: "utilization",
    trends: [],
  } as const;
  assert.deepEqual(
    paginateMachineVolumes(groups, { ...settings, size: 1 }).visible,
    [["node-b", [fuller]]]
  );
  assert.deepEqual(
    paginateMachineVolumes(groups, { ...settings, size: 2 }).visible,
    [
      ["node-a", [balanced]],
      ["node-b", [fuller]],
    ]
  );
});

it("uses disk occupancy when claims on a shared disk report distinct usage", () => {
  const a = volume("agents", "a", ["node-a"]);
  const b: StorageVolume = {
    ...a,
    claim: "b",
    observations: a.observations.map((observation) => ({
      ...observation,
      available: { _tag: "observed", value: 250 },
      used: { _tag: "observed", value: 150 },
    })),
  };
  const volumes = [a, b];
  const shared = analyzeSharedDisks(volumes, "node-a");
  assert.equal(shared.groups.length, 1);
  assert.deepEqual(summarizeMachineVolumes(volumes, "node-a", shared), {
    available: 250,
    capacity: 1000,
    percent: 75,
    used: 750,
  });
});

it("keeps the full machine capacity when a volume filter hides a separate disk", () => {
  const visible = volume("agents", "visible", ["node-a"]);
  const hidden: StorageVolume = {
    ...visible,
    claim: "hidden",
    observations: visible.observations.map((observation) => ({
      ...observation,
      available: { _tag: "observed", value: 500 },
      capacity: { _tag: "observed", value: 1500 },
      used: { _tag: "observed", value: 1000 },
    })),
  };
  const unrelated = volume("agents", "other-machine", ["node-b"]);
  const snapshot = [visible, hidden, unrelated];
  const matching = filterVolumes(snapshot, "visible");
  const node = groupVolumesByMachine(matching)[0]?.[0];
  assert(node === "node-a");
  assert.deepEqual(matching, [visible]);
  assert.deepEqual(
    machineCapacityOf(snapshot, node, analyzeSharedDisks(snapshot, node)),
    {
      available: 900,
      capacity: 2500,
      percent: 64,
      used: 1600,
    }
  );
});

it("does not infer shared-disk usage when every claim is missing that reading", () => {
  const volumes = ["a", "b"].map((claim): StorageVolume => {
    const entry = volume("agents", claim, ["node-a"]);
    return {
      ...entry,
      observations: entry.observations.map((reading) => ({
        ...reading,
        used: { _tag: "missing" },
      })),
    };
  });
  const shared = analyzeSharedDisks(volumes, "node-a");
  assert.equal(shared.groups.length, 1);
  assert.deepEqual(summarizeMachineVolumes(volumes, "node-a", shared), {
    available: 400,
    capacity: 1000,
    percent: undefined,
    used: undefined,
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

it("compares actual endpoints and leaves missing time spans unknown", () => {
  const { points } = trend("agents", "data", "node-a", 3072, 1024);
  const summary = historySummary(points);
  assert.equal(summary?.label, "2.0 KiB less used");
  assert.equal(summary?.readings, "3.0 KiB → 1.0 KiB");
  assert.equal(
    historySummary(trend("agents", "data", "node-a", 0, 0).points)?.label,
    "No net change"
  );
  assert.isNull(historySummary([]));
  assert.isNull(historySummary(points.slice(1)));
  assert.isNull(historySummary(points.toReversed()));
  assert.isNull(
    historySummary(points.map((point) => ({ ...point, at: 1000 })))
  );
});
