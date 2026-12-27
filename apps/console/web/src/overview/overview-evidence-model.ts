import type {
  OverviewDataset,
  OverviewEvidence,
} from "@homelab/api/overview-evidence";
import { DateTime, Option } from "effect";

const HOUR_MS = 60 * 60 * 1000;
const FRESHNESS_MS = 2 * 60 * 1000;
const ageOf = (at: string | null, nowMs: number) =>
  at === null
    ? Number.NaN
    : nowMs -
      Option.match(DateTime.make(at), {
        onNone: () => Number.NaN,
        onSome: DateTime.toEpochMillis,
      });

export const evidenceSources = (
  snapshot: OverviewEvidence | null,
  nowMs: number,
  transportDown: boolean
) =>
  (snapshot?.provenance.sources ?? []).map(
    ({ id, label, observedAt, status }) => {
      const age = ageOf(observedAt, nowMs);
      let state: typeof status | "paused" = status;
      if (status === "live" && transportDown) {
        state = "paused";
      } else if (status === "live" && !(age >= 0 && age <= FRESHNESS_MS)) {
        state = "stale";
      }
      return {
        id,
        label,
        lastGoodAt: observedAt,
        state,
      };
    }
  );

const overdue = (at: string | null, cadence: number | null, nowMs: number) =>
  cadence !== null && ageOf(at, nowMs) > cadence * HOUR_MS;

const assessedDataset = (
  dataset: OverviewDataset,
  nowMs: number
): OverviewDataset => {
  const { backup, cadenceHours, restore } = dataset;
  return {
    ...dataset,
    backup: {
      ...backup,
      state:
        backup.state === "ok" &&
        overdue(backup.lastCompletedAt, cadenceHours, nowMs)
          ? "overdue"
          : backup.state,
    },
    restore: {
      ...restore,
      state:
        restore.state === "verified" &&
        overdue(restore.lastVerifiedAt, cadenceHours, nowMs)
          ? "overdue"
          : restore.state,
    },
  };
};

export const overviewEvidenceModels = (
  snapshot: OverviewEvidence | null,
  nowMs: number
) => {
  const work = snapshot?.workT3Capacity;
  return {
    capacity: work
      ? {
          ...work,
          buildMarginBytes:
            work.sharedSsdAvailableBytes === null
              ? null
              : work.sharedSsdAvailableBytes - work.buildStartFloorBytes,
        }
      : null,
    datasets:
      snapshot?.datasets.map((dataset) => assessedDataset(dataset, nowMs)) ??
      [],
    deploy: snapshot?.deploy ?? null,
  };
};
