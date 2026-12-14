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
  unconfigured:
    "Unconfigured · no host paths scanned. Physical SSD attribution is unsupported. Enabling requires reviewed roots, mount boundaries, bounded scans, and safe Git object handling.",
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
