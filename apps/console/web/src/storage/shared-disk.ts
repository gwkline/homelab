import type { StorageVolume } from "@homelab/api/storage";

import { observationOf } from "./storage-page-def.ts";

export interface SharedDisk {
  readonly groupId: string;
  readonly node: string;
  readonly count: number;
  readonly duplicateUsage: boolean;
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

const hasDuplicateUsage = (
  readings: readonly DiskReading[],
  tolerance: number
) => {
  let min = Infinity;
  let max = -Infinity;
  for (const { used } of readings) {
    if (used === undefined) {
      return false;
    }
    min = Math.min(min, used);
    max = Math.max(max, used);
  }
  return max - min <= tolerance;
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
  for (const readings of byDiskSize.values()) {
    const sorted = readings.toSorted((a, b) => a.available - b.available);
    for (let start = 0; start < sorted.length;) {
      const first = sorted[start];
      if (first === undefined) {
        break;
      }
      const tolerance = toleranceOf(first.capacity);
      let end = start + 1;
      while (
        end < sorted.length &&
        (sorted[end]?.available ?? Infinity) - first.available <= tolerance
      ) {
        end += 1;
      }
      const matches = sorted.slice(start, end);
      start = end;
      if (matches.length < 2) {
        continue;
      }
      const group: SharedDisk = {
        count: matches.length,
        duplicateUsage: hasDuplicateUsage(matches, tolerance),
        groupId: JSON.stringify([first.node, first.capacity, first.available]),
        node: first.node,
        volumes: matches.map(({ volume }) => volume),
      };
      groups.push(group);
      for (const volume of group.volumes) {
        byVolume.set(volumeKey(volume), group);
      }
    }
  }
  return { byVolume, groups };
};
