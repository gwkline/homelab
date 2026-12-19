import type {
  StorageTrends,
  StorageObservation,
  StorageValue,
} from "@homelab/api/storage";

import { localTimestamp } from "../data/time.ts";
import { formatBytes } from "./storage-number-format.ts";
import { utilizationOf } from "./storage-page-def.ts";

export { formatBytes } from "./storage-number-format.ts";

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

export const trendMessageOf = (
  trends: StorageTrends | null,
  status: "connecting" | "down" | "live"
): string => {
  if (trends === null) {
    return status === "connecting"
      ? "Loading range comparisons…"
      : "Range comparisons unavailable; growth sort has unknown values.";
  }
  if (status === "down") {
    return `Stale range comparison (${trends.state}) · last queried ${localTimestamp(trends.queriedAt)}. Reload to retry.`;
  }
  if (trends.state === "denied") {
    return "Metrics access denied for range comparisons.";
  }
  if (trends.state === "unavailable") {
    return "Metrics range history is unavailable. Reload to retry.";
  }
  if (trends.state === "failed") {
    return "Metrics range history failed validation. Reload to retry.";
  }
  if (trends.state === "empty") {
    return "No range samples were returned.";
  }
  if (trends.state === "partial") {
    return `Some changes are unavailable. Comparisons cover up to 250 changes · queried ${localTimestamp(trends.queriedAt)}`;
  }
  return `Change in space used over ${trends.range}`;
};
