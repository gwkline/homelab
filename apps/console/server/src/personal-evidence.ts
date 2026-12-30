import type { OverviewEvidence } from "@homelab/api/overview-evidence";
import type { PersonalCoverage } from "@homelab/domain/personal-coverage";
import { Equal } from "effect";

import { runNotes } from "./overview-evidence-run-status.ts";
import { epoch, iso } from "./overview-evidence-time.ts";
import {
  personalBackups,
  personalNotes,
  personalWorkloads,
} from "./personal-scope.ts";

// A payload's own scope tag proves nothing about what it carries, so everything
// a reader passes on is checked against what a personal publisher can write.

const workloadKey = ({
  name,
  namespace,
}: {
  readonly name: string;
  readonly namespace: string;
}) => `${namespace}/${name}`;
const allowedWorkloads = new Set(personalWorkloads.map(workloadKey));
const allowedNotes = new Set<string | null>([
  null,
  ...Object.values(runNotes),
  ...Object.values(personalNotes),
]);

// Anything but the publisher's own format could be free text a date parser
// happens to accept.
const isTime = (value: string | null) => {
  if (value === null) {
    return true;
  }
  const ms = epoch(value);
  return Number.isFinite(ms) && iso(ms) === value;
};

const unique = (values: readonly string[]) =>
  new Set(values).size === values.length;

export const isPersonalCoverage = ({
  observedAt,
  workloads,
}: PersonalCoverage) =>
  isTime(observedAt) &&
  unique(workloads.map(workloadKey)) &&
  workloads.every(
    (workload) =>
      allowedWorkloads.has(workloadKey(workload)) && isTime(workload.observedAt)
  );

const isPersonalDataset = (
  dataset: OverviewEvidence["datasets"][number],
  blank: OverviewEvidence["datasets"][number]
) => {
  const { backup, cadenceHours, id, label, restore, scope } = dataset;
  if (label !== blank.label || scope !== blank.scope) {
    return false;
  }
  if (!(allowedNotes.has(backup.note) && allowedNotes.has(restore.note))) {
    return false;
  }
  const schedule = personalBackups.find((entry) => entry.id === id);
  if (schedule === undefined) {
    return (
      cadenceHours === null &&
      backup.state === "unavailable" &&
      backup.lastCompletedAt === null &&
      restore.state === "unavailable" &&
      restore.lastVerifiedAt === null
    );
  }
  return (
    (cadenceHours === null || cadenceHours === schedule.backup.hours) &&
    isTime(backup.lastCompletedAt) &&
    isTime(restore.lastVerifiedAt)
  );
};

export const isPersonalOverview = (
  snapshot: OverviewEvidence,
  blank: OverviewEvidence
) => {
  const { connectivity, coverage, datasets, deploy, provenance } = snapshot;
  return (
    coverage !== undefined &&
    isPersonalCoverage(coverage) &&
    // Personal publishers collect none of these.
    Equal.equals(connectivity, blank.connectivity) &&
    Equal.equals(deploy, blank.deploy) &&
    Equal.equals(snapshot.workT3Capacity, blank.workT3Capacity) &&
    unique(datasets.map(({ id }) => id)) &&
    datasets.every((dataset) => {
      const match = blank.datasets.find(({ id }) => id === dataset.id);
      return match !== undefined && isPersonalDataset(dataset, match);
    }) &&
    isTime(provenance.generatedAt) &&
    unique(provenance.sources.map(({ id }) => id)) &&
    provenance.sources.every(
      ({ id, label, observedAt }) =>
        isTime(observedAt) &&
        blank.provenance.sources.some(
          (source) => source.id === id && source.label === label
        )
    )
  );
};
