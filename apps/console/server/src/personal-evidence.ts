import type {
  OverviewDataset,
  OverviewEvidence,
  OverviewEvidenceSourceStatus,
} from "@homelab/api/overview-evidence";
import type {
  PersonalCoverage,
  PersonalWorkload,
} from "@homelab/domain/personal-coverage";
import { Equal } from "effect";

import { runNotes } from "./overview-evidence-run-status.ts";
import { epoch, iso } from "./overview-evidence-time.ts";
import {
  personalBackups,
  personalMaxAgeSeconds,
  personalNotes,
  personalWorkloads,
} from "./personal-scope.ts";

// A payload's own scope tag proves nothing about what it carries, so a reader
// accepts only what a personal publisher could have written.

const clockSkewMs = 60_000;
const hourMs = 3_600_000;

// Anything but the publisher's own format could be free text a date parser
// happens to accept.
const isTime = (value: string) => {
  const ms = epoch(value);
  return Number.isFinite(ms) && iso(ms) === value;
};

const isPublishedWorkload = (
  { desired, observedAt, ready, state }: PersonalWorkload,
  publishedAt: string
) => {
  if (observedAt === null) {
    return desired === null && ready === null && state === "unknown";
  }
  if (observedAt !== publishedAt || desired === null) {
    return false;
  }
  if (ready === null) {
    return state === "unknown";
  }
  return state === (desired > 0 && ready >= desired ? "ready" : "degraded");
};

const isPersonalCoverage = (
  { observedAt, workloads }: PersonalCoverage,
  now: number
) =>
  isTime(observedAt) &&
  epoch(observedAt) - now <= clockSkewMs &&
  workloads.length === personalWorkloads.length &&
  personalWorkloads.every(({ name, namespace }, index) => {
    const workload = workloads[index];
    return (
      workload?.name === name &&
      workload.namespace === namespace &&
      isPublishedWorkload(workload, observedAt)
    );
  });

type RunState = OverviewDataset["backup"]["state"];

const timedNote = (state: RunState, inWindow: boolean) => {
  if (state === "ok") {
    return inWindow ? null : undefined;
  }
  if (state === "overdue") {
    return inWindow ? undefined : runNotes.overdue;
  }
  if (state === "unavailable") {
    return inWindow ? personalNotes.unconfirmed : undefined;
  }
  return state === "suspended-template" ? runNotes.suspended : undefined;
};

const untimedNote = (state: RunState) => {
  if (state === "never") {
    return runNotes.waiting;
  }
  if (state === "overdue") {
    return runNotes.overdue;
  }
  if (state === "unavailable") {
    return runNotes.unavailable;
  }
  return state === "suspended-template" ? runNotes.suspended : undefined;
};

// The one note a named schedule's status can produce for a state, or undefined
// where it cannot produce the state at all.
const runNote = (
  state: RunState,
  at: string | null,
  hours: number,
  publishedAt: string
) => {
  if (at === null) {
    return untimedNote(state);
  }
  const age = epoch(publishedAt) - epoch(at);
  if (!isTime(at) || age < 0) {
    return;
  }
  return timedNote(state, age <= hours * hourMs);
};

type Schedule = (typeof personalBackups)[number];

const isPublishedBackup = (
  { lastCompletedAt, note, state }: OverviewDataset["backup"],
  { backup, verify }: Schedule,
  publishedAt: string
) => {
  const expected = runNote(state, lastCompletedAt, backup.hours, publishedAt);
  return (
    expected !== undefined &&
    (note === expected ||
      (verify !== null && note === personalNotes.unverified))
  );
};

const isPublishedRestore = (
  { lastVerifiedAt, note, state }: OverviewDataset["restore"],
  { restore }: Schedule,
  publishedAt: string
) => {
  if (restore === null) {
    return (
      state === "disabled" &&
      lastVerifiedAt === null &&
      note === personalNotes.noDrill
    );
  }
  return (
    note ===
    runNote(
      state === "verified" ? "ok" : state,
      lastVerifiedAt,
      restore.hours,
      publishedAt
    )
  );
};

const isPublishedDataset = (
  dataset: OverviewDataset,
  blank: OverviewDataset,
  publishedAt: string
) => {
  const schedule = personalBackups.find(({ id }) => id === blank.id);
  if (schedule === undefined) {
    const note = personalNotes.outsideScope;
    return Equal.equals(dataset, {
      ...blank,
      backup: { ...blank.backup, note },
      restore: { ...blank.restore, note },
    });
  }
  return (
    dataset.id === blank.id &&
    dataset.label === blank.label &&
    dataset.scope === blank.scope &&
    dataset.cadenceHours === schedule.backup.hours &&
    isPublishedBackup(dataset.backup, schedule, publishedAt) &&
    isPublishedRestore(dataset.restore, schedule, publishedAt)
  );
};

// Only the backup source is collected. It reports a failure only when a
// required schedule could not be read, which leaves that run unavailable.
const isPublishedSources = (
  sources: readonly OverviewEvidenceSourceStatus[],
  blank: readonly OverviewEvidenceSourceStatus[],
  datasets: readonly OverviewDataset[],
  publishedAt: string
) =>
  sources.length === blank.length &&
  blank.every((expected, index) => {
    const source = sources[index];
    if (expected.id !== "backups") {
      return Equal.equals(source, expected);
    }
    if (
      source === undefined ||
      source.id !== expected.id ||
      source.label !== expected.label
    ) {
      return false;
    }
    if (source.status === "live") {
      return source.observedAt === publishedAt;
    }
    return (
      source.status !== "stale" &&
      source.observedAt === null &&
      datasets.some(
        ({ backup, id, restore }) =>
          personalBackups.some((entry) => entry.id === id && !entry.optional) &&
          [backup.note, restore.note].includes(runNotes.unavailable)
      )
    );
  });

export const isPersonalOverview = (
  snapshot: OverviewEvidence,
  blank: OverviewEvidence,
  now: number
) => {
  const { connectivity, coverage, datasets, deploy, provenance } = snapshot;
  return (
    coverage !== undefined &&
    isPersonalCoverage(coverage, now) &&
    provenance.generatedAt === coverage.observedAt &&
    // Personal publishers collect none of these.
    Equal.equals(connectivity, blank.connectivity) &&
    Equal.equals(deploy, blank.deploy) &&
    Equal.equals(snapshot.workT3Capacity, blank.workT3Capacity) &&
    datasets.length === blank.datasets.length &&
    blank.datasets.every((expected, index) => {
      const dataset = datasets[index];
      return (
        dataset !== undefined &&
        isPublishedDataset(dataset, expected, coverage.observedAt)
      );
    }) &&
    isPublishedSources(
      provenance.sources,
      blank.provenance.sources,
      datasets,
      coverage.observedAt
    )
  );
};

export const isPersonalFleet = (
  {
    coverage,
    generatedAt,
    maxAgeSeconds,
  }: {
    readonly coverage: PersonalCoverage;
    readonly generatedAt: string;
    readonly maxAgeSeconds: number;
  },
  now: number
) =>
  maxAgeSeconds === personalMaxAgeSeconds &&
  generatedAt === coverage.observedAt &&
  isPersonalCoverage(coverage, now);
