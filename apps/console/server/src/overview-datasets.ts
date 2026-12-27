import type {
  Dataset,
  DatasetName,
  ProtectionEvidence,
} from "@homelab/api/overview";
import { DateTime, Option, Schema } from "effect";

import { iso, Metadata, optional, Text } from "./overview-kube.ts";

const hour = 3600;

export const CronJobs = Schema.Array(
  Schema.Struct({
    metadata: Metadata,
    spec: Schema.Struct({ suspend: optional(Schema.Boolean) }),
    status: optional(Schema.Struct({ lastSuccessfulTime: optional(Text) })),
  })
);
export const Jobs = Schema.Array(
  Schema.Struct({
    metadata: Metadata,
    status: optional(
      Schema.Struct({
        completionTime: optional(Text),
        conditions: optional(
          Schema.Array(
            Schema.Struct({
              lastTransitionTime: optional(Text),
              status: Text,
              type: Text,
            })
          )
        ),
      })
    ),
  })
);
type CronJobList = typeof CronJobs.Type;
type JobList = typeof Jobs.Type;

interface Schedule {
  readonly namespace: string;
  readonly name: string;
  // Matches the backup-alerts staleness thresholds.
  readonly maxAgeHours: number;
}

const schedule = (
  namespace: string,
  name: string,
  maxAgeHours: number
): Schedule => ({ maxAgeHours, name, namespace });

const datasetPlan: readonly {
  readonly name: DatasetName;
  readonly scope: string;
  readonly backups: readonly Schedule[];
  readonly restores: readonly Schedule[];
  readonly restoreKind: Dataset["restoreKind"];
}[] = [
  {
    backups: [schedule("backup", "nas-backup", 192)],
    name: "NAS",
    restoreKind: "restore",
    restores: [schedule("backup", "nas-restore-drill", 192)],
    scope: "NAS archive, offsite. Restore check samples one file",
  },
  {
    backups: [schedule("photos", "photos-backup", 36)],
    name: "Photos",
    restoreKind: "restore",
    restores: [schedule("photos", "photos-restore-drill", 192)],
    scope: "Photo library and database, offsite",
  },
  {
    backups: [schedule("database", "pg-backup", 36)],
    name: "Postgres",
    restoreKind: "dump-read",
    restores: [schedule("database", "pg-restore-drill", 36)],
    scope: "Knowledge database dump",
  },
  {
    backups: [
      schedule("work", "pvc-backup-data-work-t3code-ssd", 36),
      schedule("work", "pvc-backup-t3state-work-t3code-ssd", 36),
    ],
    name: "Work T3",
    restoreKind: "none",
    restores: [],
    scope: "Both SSD workspace volumes",
  },
  {
    backups: [schedule("agents", "executor-backup", 36)],
    name: "Executor",
    restoreKind: "none",
    restores: [],
    scope: "Executor data volume",
  },
];

const millisOf = (value: string | undefined) => {
  if (value === undefined) {
    return null;
  }
  return Option.getOrNull(
    Option.map(DateTime.make(value), DateTime.toEpochMillis)
  );
};

const runsOf = ({ name, namespace }: Schedule, jobs: JobList) =>
  jobs.flatMap(({ metadata, status }) => {
    // Console-started Jobs name their schedule in a label, not an owner.
    const owned =
      metadata.namespace === namespace &&
      (metadata.labels?.["homelab.gwkline.io/storage-action"] === name ||
        metadata.ownerReferences?.some(
          (owner) => owner.kind === "CronJob" && owner.name === name
        ));
    const done = status?.conditions?.find(
      (item) =>
        item.status === "True" &&
        (item.type === "Complete" || item.type === "Failed")
    );
    const at = millisOf(status?.completionTime ?? done?.lastTransitionTime);
    return owned && done && at !== null
      ? [{ at, failed: done.type === "Failed" }]
      : [];
  });

const scheduleEvidence = (
  target: Schedule,
  cronJobs: CronJobList | null,
  jobs: JobList | null,
  now: number
): ProtectionEvidence => {
  const cron = cronJobs?.find(
    ({ metadata }) =>
      metadata.name === target.name && metadata.namespace === target.namespace
  );
  if (cronJobs === null) {
    return { lastSuccessAt: null, state: "unavailable" };
  }
  if (cron === undefined) {
    return { lastSuccessAt: null, state: "not-configured" };
  }
  const runs = runsOf(target, jobs ?? []);
  const successes = runs.filter((run) => !run.failed).map((run) => run.at);
  const recorded = millisOf(cron.status?.lastSuccessfulTime);
  if (recorded !== null) {
    successes.push(recorded);
  }
  const success = successes.length ? Math.max(...successes) : null;
  const lastSuccessAt = success === null ? null : iso(success);
  if (runs.some((run) => run.failed && run.at > (success ?? 0))) {
    return { lastSuccessAt, state: "failed" };
  }
  if (cron.spec.suspend === true) {
    return {
      lastSuccessAt,
      state: success === null ? "disabled" : "template",
    };
  }
  // Without Job history a newer failure cannot be ruled out.
  if (jobs === null) {
    return { lastSuccessAt, state: "unavailable" };
  }
  if (success === null) {
    return { lastSuccessAt, state: "never" };
  }
  return {
    lastSuccessAt,
    state:
      now - success > target.maxAgeHours * hour * 1000 ? "overdue" : "current",
  };
};

// Worst first, so a dataset is only as protected as its weakest claim.
const severity: readonly ProtectionEvidence["state"][] = [
  "failed",
  "unavailable",
  "not-configured",
  "disabled",
  "never",
  "overdue",
  "template",
  "current",
];

const combine = (
  readings: readonly ProtectionEvidence[]
): ProtectionEvidence => {
  const [worst] = readings.toSorted(
    (a, b) => severity.indexOf(a.state) - severity.indexOf(b.state)
  );
  if (worst === undefined) {
    return { lastSuccessAt: null, state: "not-configured" };
  }
  const times = readings.map((reading) => reading.lastSuccessAt);
  return {
    // The dataset was last complete when its oldest part was.
    lastSuccessAt: times.includes(null) ? null : (times.toSorted()[0] ?? null),
    state: worst.state,
  };
};

export const datasetsFrom = (
  cronJobs: CronJobList | null,
  jobs: JobList | null,
  now: number
): Dataset[] =>
  datasetPlan.map(({ backups, name, restoreKind, restores, scope }) => {
    const read = (target: Schedule) =>
      scheduleEvidence(target, cronJobs, jobs, now);
    return {
      backup: combine(backups.map(read)),
      name,
      restore: combine(restores.map(read)),
      restoreKind,
      scope,
    };
  });
