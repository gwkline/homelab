import type {
  StorageTrendSeries,
  StorageValue,
  StorageVolume,
} from "@homelab/api/storage";

import type { analyzeSharedDisks } from "./shared-disk.ts";
import { volumeKey } from "./shared-disk.ts";
import type { StorageSort } from "./storage-page-def.ts";
import {
  compareVolumeSortValues,
  observationOf,
  volumeSortValueOf,
} from "./storage-page-def.ts";
import { pageCountOf } from "./storage-pagination.ts";

export const groupVolumesByMachine = (
  volumes: readonly StorageVolume[],
  scope?: string
) => {
  const groups = new Map<string | null, StorageVolume[]>();
  for (const volume of volumes) {
    const nodes = new Set(
      volume.observations.flatMap(({ node }) => (node === null ? [] : [node]))
    );
    for (const node of nodes.size === 0 ? [null] : nodes) {
      if (scope !== undefined && node !== scope) {
        continue;
      }
      const group = groups.get(node);
      if (group === undefined) {
        groups.set(node, [volume]);
      } else {
        group.push(volume);
      }
    }
  }
  return [...groups].toSorted(([a], [b]) => {
    if (a === null || b === null) {
      return Number(a === null) - Number(b === null);
    }
    return a.localeCompare(b);
  });
};

const validBytes = (value: StorageValue | undefined, limit = Infinity) =>
  value?._tag === "observed" && value.value >= 0 && value.value <= limit
    ? value.value
    : undefined;

export const paginateMachineVolumes = (
  groups: ReturnType<typeof groupVolumesByMachine>,
  settings: {
    readonly size: number;
    readonly page: number;
    readonly sort: StorageSort;
    readonly dir: "asc" | "desc";
    readonly trends: readonly StorageTrendSeries[];
  }
) => {
  const { size, sort, dir, trends } = settings;
  const rows = groups.flatMap(([node, volumes]) =>
    volumes.map((volume) => ({
      node,
      rank: volumeSortValueOf(volume, sort, trends, node),
      volume,
    }))
  );
  const total = rows.length;
  const pageCount = pageCountOf(total, size);
  const page = Math.min(settings.page, pageCount);
  const start = (page - 1) * size;
  const end = Math.min(start + size, total);
  const onPage = Map.groupBy(
    rows
      .toSorted((a, b) => compareVolumeSortValues(a.rank, b.rank, dir))
      .slice(start, end),
    ({ node }) => node
  );
  const visible = groups.flatMap(([node]) => {
    const group = onPage.get(node);
    return group ? [[node, group.map(({ volume }) => volume)] as const] : [];
  });
  return {
    end,
    page,
    pageCount,
    start: total === 0 ? 0 : start + 1,
    total,
    visible,
  };
};

const sum = (total: number | undefined, value: number | undefined) =>
  total === undefined || value === undefined ? undefined : total + value;

const hasDistinctUsage = (
  disk: ReturnType<typeof analyzeSharedDisks>["groups"][number],
  shared: ReturnType<typeof analyzeSharedDisks>,
  capacity: number
) => {
  const clusters = new Set(
    disk.volumes.flatMap((member) => {
      const used = validBytes(observationOf(member, disk.node)?.used, capacity);
      if (used === undefined) {
        return [];
      }
      const key = volumeKey(member);
      return [shared.duplicateUsageByVolume.get(key)?.id ?? key];
    })
  );
  return clusters.size > 1;
};

const diskUsageOf = (
  members: readonly StorageVolume[],
  node: string,
  capacity: number | undefined
) => {
  let available: number | undefined;
  let used: number | undefined;
  for (const member of members) {
    const reading = observationOf(member, node);
    const free = validBytes(reading?.available, capacity);
    const occupied = validBytes(reading?.used, capacity);
    if (free !== undefined) {
      available = Math.min(available ?? free, free);
    }
    if (occupied !== undefined) {
      used = Math.max(used ?? occupied, occupied);
    }
  }
  return { available, used };
};

export const summarizeMachineVolumes = (
  volumes: readonly StorageVolume[],
  node: string,
  shared: ReturnType<typeof analyzeSharedDisks>
) => {
  const seen = new Set<(typeof shared.groups)[number]>();
  let capacity: number | undefined = 0;
  let available: number | undefined = 0;
  let used: number | undefined = 0;
  for (const volume of volumes) {
    const disk = shared.byVolume.get(volumeKey(volume));
    if (disk !== undefined) {
      if (seen.has(disk)) {
        continue;
      }
      seen.add(disk);
    }
    const observation = observationOf(volume, node);
    const diskCapacity = validBytes(observation?.capacity);
    const { available: diskAvailable, used: maxUsed } = diskUsageOf(
      disk?.volumes ?? [volume],
      node,
      diskCapacity
    );
    let diskUsed = maxUsed;
    if (
      disk &&
      diskCapacity !== undefined &&
      diskAvailable !== undefined &&
      hasDistinctUsage(disk, shared, diskCapacity)
    ) {
      diskUsed = diskCapacity - diskAvailable;
    }
    capacity = sum(capacity, diskCapacity === 0 ? undefined : diskCapacity);
    available = sum(available, diskAvailable);
    used = sum(used, diskUsed);
  }
  return {
    available,
    capacity,
    percent:
      used === undefined || !capacity ? undefined : (used / capacity) * 100,
    used,
  };
};

export const machineCapacityOf = (
  snapshotVolumes: readonly StorageVolume[],
  node: string,
  shared: ReturnType<typeof analyzeSharedDisks>
) =>
  summarizeMachineVolumes(
    snapshotVolumes.filter(({ observations }) =>
      observations.some((observation) => observation.node === node)
    ),
    node,
    shared
  );
