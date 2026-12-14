import type { LocalDiskInventory } from "@homelab/api/local-disk";
import { LocalDiskInventory as Inventory } from "@homelab/api/local-disk";
import type { StorageRange } from "@homelab/api/storage";
import { Effect } from "effect";

import {
  appendLocalStorageSample,
  collectLocalStorage,
} from "./local-storage-collector.ts";
import type {
  LocalStorageMeasurement,
  LocalStorageSnapshot,
  LocalStorageSample,
} from "./local-storage-collector.ts";

const RANGE_MS: Record<StorageRange, number> = {
  "1h": 3_600_000,
  "24h": 86_400_000,
  "6h": 21_600_000,
  "7d": 604_800_000,
};

export type LocalDiskSource = (
  range: StorageRange
) => Effect.Effect<LocalDiskInventory>;

const valueSample = (
  measurement: LocalStorageMeasurement,
  at: number
): LocalStorageSample | null => {
  if (measurement.kind !== "filesystem") {
    return measurement.samples.at(-1) ?? null;
  }
  if (measurement.usedBytes === null) {
    return null;
  }
  return { at, value: measurement.usedBytes };
};

const inventoryFromSnapshot = (
  snapshot: LocalStorageSnapshot,
  histories: Map<string, readonly LocalStorageSample[]>,
  range: StorageRange
): LocalDiskInventory => {
  if (snapshot.state === "unconfigured") {
    return Inventory.make({
      measurements: [],
      observedAt: null,
      physicalDevices: "unsupported",
      state: "unconfigured",
    });
  }
  const at = snapshot.observedAt;
  const threshold =
    at === null ? Number.NEGATIVE_INFINITY : at - RANGE_MS[range];
  const measurements = snapshot.measurements.map((measurement) => {
    const next = at === null ? null : valueSample(measurement, at);
    const prior = histories.get(measurement.id) ?? [];
    const samples =
      next === null ? prior : appendLocalStorageSample(prior, next);
    histories.set(measurement.id, samples);
    return {
      ...measurement,
      samples: samples
        .filter((sample) => sample.at >= threshold)
        .map((sample) => ({ at: sample.at, value: sample.value })),
    };
  });
  return Inventory.make({
    measurements,
    observedAt: at === null ? null : new Date(at).toISOString(),
    physicalDevices: "unsupported",
    state: inventoryState(measurements.length, snapshot.state),
  });
};

const inventoryState = (
  measurementCount: number,
  sourceState: LocalStorageSnapshot["state"]
): LocalDiskInventory["state"] => {
  if (measurementCount === 0) {
    return "empty";
  }
  return sourceState === "partial" ? "partial" : "available";
};

/** Source injection point shared by production collector and synthetic fixtures. */
const makeLocalDiskSource = (
  collect: () => Effect.Effect<LocalStorageSnapshot>
): LocalDiskSource => {
  const histories = new Map<string, readonly LocalStorageSample[]>();
  return (range) =>
    Effect.map(collect(), (snapshot) =>
      inventoryFromSnapshot(snapshot, histories, range)
    );
};

export const LocalDiskCollectorSource = makeLocalDiskSource(() =>
  collectLocalStorage()
);
