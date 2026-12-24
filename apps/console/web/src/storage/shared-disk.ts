import type { StorageVolume } from "@homelab/api/storage";

import { observationOf } from "./storage-page-def.ts";

export interface SharedDisk {
  readonly node: string;
  readonly count: number;
  readonly volumes: readonly StorageVolume[];
}

interface DuplicateUsage {
  readonly id: string;
  readonly node: string;
  readonly volumes: readonly StorageVolume[];
}

interface DiskReading {
  readonly available: number;
  readonly capacity: number;
  readonly node: string;
  readonly used: number | undefined;
  readonly volume: StorageVolume;
}

export const volumeKey = ({ namespace, claim }: StorageVolume) =>
  `${namespace}/${claim}`;

const toleranceOf = (capacity: number) =>
  Math.max(64 * 1024 * 1024, capacity * 0.01);

const diskReadingOf = (
  volume: StorageVolume,
  node: string | undefined
): DiskReading | undefined => {
  const sample = observationOf(volume, node);
  if (
    sample === undefined ||
    sample.node === null ||
    sample.capacity._tag !== "observed" ||
    sample.capacity.value <= 0 ||
    sample.available._tag !== "observed"
  ) {
    return undefined;
  }
  return {
    available: sample.available.value,
    capacity: sample.capacity.value,
    node: sample.node,
    used: sample.used._tag === "observed" ? sample.used.value : undefined,
    volume,
  };
};

const clustersOf = <T>(
  readings: readonly T[],
  valueOf: (reading: T) => number,
  tolerance: number
) => {
  const sorted = readings.toSorted((a, b) => valueOf(a) - valueOf(b));
  const clusters: T[][] = [];
  let cluster: T[] = [];
  let minimum = -Infinity;
  for (const reading of sorted) {
    const value = valueOf(reading);
    if (value - minimum > tolerance) {
      cluster = [];
      clusters.push(cluster);
      minimum = value;
    }
    cluster.push(reading);
  }
  return clusters.filter((members) => members.length > 1);
};

const duplicateClustersOf = (
  readings: readonly DiskReading[],
  capacity: number
) => {
  const eligible = readings.flatMap(({ available, used, volume }) =>
    used !== undefined &&
    used <= capacity &&
    used + available >= capacity * 0.85
      ? [{ used, volume }]
      : []
  );
  return clustersOf(
    eligible,
    ({ used }) => used,
    Math.max(4 * 1024 * 1024, capacity * 0.002)
  );
};

export const analyzeSharedDisks = (
  volumes: readonly StorageVolume[],
  node?: string
) => {
  const byDiskSize = new Map<string, DiskReading[]>();
  for (const volume of volumes) {
    const reading = diskReadingOf(volume, node);
    if (reading === undefined) {
      continue;
    }
    const key = JSON.stringify([reading.node, reading.capacity]);
    const readings = byDiskSize.get(key);
    if (readings === undefined) {
      byDiskSize.set(key, [reading]);
    } else {
      readings.push(reading);
    }
  }

  const groups: SharedDisk[] = [];
  const byVolume = new Map<string, SharedDisk>();
  const duplicateUsageByVolume = new Map<string, DuplicateUsage>();
  for (const readings of byDiskSize.values()) {
    const first = readings[0];
    if (first === undefined) {
      continue;
    }
    const { capacity, node: diskNode } = first;
    for (const matches of clustersOf(
      readings,
      ({ available }) => available,
      toleranceOf(capacity)
    )) {
      const group: SharedDisk = {
        count: matches.length,
        node: diskNode,
        volumes: matches.map(({ volume }) => volume),
      };
      groups.push(group);
      for (const volume of group.volumes) {
        byVolume.set(volumeKey(volume), group);
      }
      for (const duplicates of duplicateClustersOf(matches, capacity)) {
        const members = duplicates.map(({ volume }) => volume);
        const keys = members.map(volumeKey).toSorted();
        const duplicate: DuplicateUsage = {
          id: JSON.stringify([diskNode, keys[0]]),
          node: diskNode,
          volumes: members,
        };
        for (const key of keys) {
          duplicateUsageByVolume.set(key, duplicate);
        }
      }
    }
  }
  return { byVolume, duplicateUsageByVolume, groups };
};
