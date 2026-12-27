import type {
  OverviewDataset,
  OverviewEvidence,
} from "@homelab/api/overview-evidence";
import { DateTime, Option } from "effect";

const HOUR_MS = 60 * 60 * 1000;
const FRESHNESS_MS = 2 * 60 * 1000;
const timeOf = (at: string | null) =>
  at === null
    ? Number.NaN
    : Option.match(DateTime.make(at), {
        onNone: () => Number.NaN,
        onSome: DateTime.toEpochMillis,
      });

export const evidenceSources = (
  snapshot: OverviewEvidence | null,
  transportDown: boolean
) => {
  const serverTime = timeOf(snapshot?.provenance.generatedAt ?? null);
  return (snapshot?.provenance.sources ?? []).map(
    ({ id, label, observedAt, status }) => {
      const age = serverTime - timeOf(observedAt);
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
};

const overdue = (at: string | null, cadence: number | null, nowMs: number) =>
  cadence !== null && nowMs - timeOf(at) > cadence * HOUR_MS;

const assessedDataset = (
  dataset: OverviewDataset,
  nowMs: number
): OverviewDataset => {
  const { backup, cadenceHours } = dataset;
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
