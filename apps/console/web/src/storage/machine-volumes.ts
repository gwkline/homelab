import type { StorageValue, StorageVolume } from "@homelab/api/storage";

import type { analyzeSharedDisks } from "./shared-disk.ts";
import { volumeKey } from "./shared-disk.ts";
import { observationOf } from "./storage-page-def.ts";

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

const sum = (total: number | undefined, value: number | undefined) =>
  total === undefined || value === undefined ? undefined : total + value;

const hasDistinctUsage = (
  disk: ReturnType<typeof analyzeSharedDisks>["groups"][number],
  shared: ReturnType<typeof analyzeSharedDisks>
) => {
  const clusters = new Set(
    disk.volumes.map((member) => {
      const key = volumeKey(member);
      return shared.duplicateUsageByVolume.get(key)?.id ?? key;
    })
  );
  return clusters.size > 1;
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
    let diskAvailable: number | undefined;
    let diskUsed: number | undefined;
    for (const member of disk?.volumes ?? [volume]) {
      const reading = observationOf(member, node);
      const free = validBytes(reading?.available, diskCapacity);
      const occupied = validBytes(reading?.used, diskCapacity);
      if (free !== undefined) {
        diskAvailable = Math.min(diskAvailable ?? free, free);
      }
      if (occupied !== undefined) {
        diskUsed = Math.max(diskUsed ?? occupied, occupied);
      }
    }
    if (
      disk &&
      diskCapacity !== undefined &&
      diskAvailable !== undefined &&
      hasDistinctUsage(disk, shared)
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
