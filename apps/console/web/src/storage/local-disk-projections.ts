import type { LocalDiskMeasurement } from "@homelab/api/local-disk";
import type { StorageRange } from "@homelab/api/storage";

import type { AppRoute } from "../registry/routes.ts";
import { formatBytes } from "./storage-number-format.ts";

export const localDiskStateText = {
  available: "Filesystem observations available.",
  empty:
    "Source answered, but no filesystem or directory measurements were observed.",
  failed: "Filesystem usage response could not be read.",
  partial: "Some filesystem or directory observations are incomplete.",
  unavailable: "Filesystem usage source unavailable.",
  unconfigured: "Unconfigured · no host paths scanned.",
} as const;

export const localDiskSummary = {
  available: "Host storage readings available",
  empty: "No host storage readings",
  failed: "Host storage unavailable",
  partial: "Some host storage readings incomplete",
  unavailable: "Host storage unavailable",
  unconfigured: "Host storage isn't connected",
} as const;

export const rangeOf = (route: AppRoute): StorageRange =>
  route._tag === "Storage" ? (route.search.range ?? "24h") : "24h";

export const deltaOf = (measurement: LocalDiskMeasurement) => {
  const first = measurement.samples.at(0);
  const last = measurement.samples.at(-1);
  if (
    !measurement.complete ||
    first === undefined ||
    last === undefined ||
    first.at === last.at
  ) {
    return;
  }
  return {
    bytes: last.value - first.value,
    firstAt: first.at,
    lastAt: last.at,
    percent:
      first.value === 0
        ? null
        : ((last.value - first.value) / first.value) * 100,
  };
};

export const measurementValue = (measurement: LocalDiskMeasurement) => {
  if (!measurement.complete) {
    return "Unknown · incomplete observation";
  }
  if (measurement.usedBytes === null) {
    return "Unknown · not reported";
  }
  return formatBytes(measurement.usedBytes);
};

export const directoriesOf = (
  measurements: readonly LocalDiskMeasurement[],
  route: AppRoute
) =>
  measurements
    .filter(({ kind }) => kind !== "filesystem")
    .toSorted((left, right) => {
      const column =
        route._tag === "Storage"
          ? (route.search.diskSort ?? "growth")
          : "growth";
      const direction =
        route._tag === "Storage" && route.search.diskDir === "asc" ? 1 : -1;
      if (column === "label") {
        return direction * left.label.localeCompare(right.label);
      }
      const a = deltaOf(left)?.bytes;
      const b = deltaOf(right)?.bytes;
      if (a === undefined) {
        return b === undefined ? 0 : 1;
      }
      if (b === undefined) {
        return -1;
      }
      return direction * (a - b);
    });
