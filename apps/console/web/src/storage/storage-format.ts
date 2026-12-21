import type {
  StorageTrends,
  StorageHistory,
  StorageObservation,
  StorageValue,
} from "@homelab/api/storage";

import { localTimestamp } from "../data/time.ts";
import { formatBytes } from "./storage-number-format.ts";
import { changeOf, utilizationOf } from "./storage-page-def.ts";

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

const sampleTime = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  month: "short",
});

export const snapshotTime = (value: StorageValue) => {
  if (value._tag !== "observed" || value.value <= 0) {
    return "Snapshot time unavailable";
  }
  const date = new Date(value.value * 1000);
  return Number.isFinite(date.getTime())
    ? `Snapshot · ${sampleTime.format(date)}`
    : "Snapshot time unavailable";
};

export const historySummary = (points: StorageHistory["points"]) => {
  const change = changeOf({ node: null, points });
  if (!change) {
    return null;
  }
  const { bytes, firstAt, firstBytes, lastAt, lastBytes } = change;
  const first = new Date(firstAt);
  const last = new Date(lastAt);
  if (!Number.isFinite(first.getTime()) || !Number.isFinite(last.getTime())) {
    return null;
  }
  let label = "No net change";
  if (bytes !== 0) {
    label = `${formatBytes(Math.abs(bytes))} ${bytes > 0 ? "more" : "less"} used`;
  }
  return {
    label,
    readings: `${formatBytes(firstBytes)} → ${formatBytes(lastBytes)}`,
    window: sampleTime.formatRange(first, last),
  };
};
