import type { StorageObservation, StorageValue } from "@homelab/api/storage";

import { utilizationOf } from "./storage-page-def.ts";

export const formatBytes = (value: number): string => {
  if (!Number.isFinite(value)) {
    return "Unknown";
  }
  const absolute = Math.abs(value);
  if (absolute < 1024) {
    return `${value.toFixed(0)} B`;
  }
  const units = ["KiB", "MiB", "GiB", "TiB", "PiB"];
  let scaled = absolute;
  let index = -1;
  while (scaled >= 1024 && index < units.length - 1) {
    scaled /= 1024;
    index += 1;
  }
  const sign = value < 0 ? "−" : "";
  return `${sign}${scaled.toFixed(1)} ${units[index]}`;
};

export const valueOf = (value: StorageValue, name: string): string => {
  if (value._tag === "observed") {
    return formatBytes(value.value);
  }
  if (value._tag === "failed") {
    return `Invalid ${name} reading`;
  }
  return `No ${name} sample`;
};

export const observedAtOf = (value: StorageValue): string => {
  if (value._tag === "missing") {
    return "Observation time unavailable";
  }
  if (value._tag === "failed" || value.value <= 0) {
    return "Observation timestamp invalid";
  }
  const at = new Date(value.value * 1000);
  return Number.isFinite(at.getTime())
    ? `${at.toISOString().replace("T", " ").slice(0, 19)} UTC`
    : "Observation timestamp invalid";
};

export const utilizationLabel = (
  observation: StorageObservation | undefined
): string => {
  if (observation === undefined) {
    return "Unknown";
  }
  const used =
    observation.used._tag === "observed" ? observation.used.value : undefined;
  const capacity =
    observation.capacity._tag === "observed"
      ? observation.capacity.value
      : undefined;
  if (capacity === 0) {
    return "Unknown · capacity is zero";
  }
  if (used !== undefined && capacity !== undefined && used > capacity) {
    return "Invalid · used exceeds capacity";
  }
  const percent = utilizationOf(observation);
  return percent === undefined ? "Unknown" : `${percent.toFixed(1)}%`;
};
