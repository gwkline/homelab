import type { OverviewDataset } from "@homelab/api/overview-evidence";
import { Schema } from "effect";

import { epoch, iso } from "./overview-evidence-time.ts";

const metadata = Schema.Struct({
  annotations: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  creationTimestamp: Schema.String,
  name: Schema.String,
  ownerReferences: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        controller: Schema.optionalKey(Schema.Boolean),
        kind: Schema.String,
        name: Schema.String,
        uid: Schema.String,
      })
    )
  ),
  uid: Schema.String,
});
export const cronJob = Schema.Struct({
  metadata,
  spec: Schema.Struct({ suspend: Schema.optionalKey(Schema.Boolean) }),
  status: Schema.optionalKey(
    Schema.Struct({
      lastSuccessfulTime: Schema.optionalKey(Schema.String),
    })
  ),
});
export const job = Schema.Struct({
  metadata,
  status: Schema.optionalKey(
    Schema.Struct({
      active: Schema.optionalKey(Schema.Int),
      completionTime: Schema.optionalKey(Schema.String),
      conditions: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            lastTransitionTime: Schema.optionalKey(Schema.String),
            status: Schema.String,
            type: Schema.String,
          })
        )
      ),
    })
  ),
});

type Job = typeof job.Type;
type CronJob = typeof cronJob.Type;
export interface Run {
  readonly at: string | null;
  readonly state: OverviewDataset["backup"]["state"];
  readonly note: string | null;
}

const hour = 3_600_000;
export const runNotes = {
  failed: "A run failed after the last success; check the next run.",
  firstRun: "First run in progress; check completion before relying on it.",
  inProgress: "The next run started on time and is still in progress.",
  overdue: "No successful run within its expected window.",
  suspended: "Schedule suspended; confirm before enabling.",
  unavailable: "Schedule or run evidence is unavailable.",
  waiting: "No completed run yet; still within the first expected window.",
} as const;
export const unavailable: Run = {
  at: null,
  note: runNotes.unavailable,
  state: "unavailable",
};
export const disabled = (note: string): Run => ({
  at: null,
  note,
  state: "disabled",
});

const timestamp = (value: string | undefined, now: number) => {
  if (value === undefined) {
    return null;
  }
  const ms = epoch(value);
  return Number.isFinite(ms) && ms <= now ? iso(ms) : null;
};

const ownedBy = (schedule: CronJob, meta: Job["metadata"]) =>
  meta.ownerReferences?.some(
    ({ controller, kind, name, uid }) =>
      controller === true &&
      kind === "CronJob" &&
      name === schedule.metadata.name &&
      uid === schedule.metadata.uid
  ) === true;

const isNasSeed = (meta: Job["metadata"], created: string, now: number) =>
  meta.name === "nas-backup-seed" &&
  meta.annotations?.["cronjob.kubernetes.io/instantiate"] === "manual" &&
  meta.ownerReferences?.every(({ controller }) => controller !== true) !==
    false &&
  (timestamp(meta.creationTimestamp, now) ?? "") >= created;

const runHistory = (
  runs: readonly Job[],
  lastSuccess: string | undefined,
  created: string,
  now: number
) => {
  const successes = [timestamp(lastSuccess, now)];
  const failures: string[] = [];
  const activeStarts: string[] = [];
  for (const { metadata: meta, status } of runs) {
    const completed = timestamp(status?.completionTime, now);
    if (completed !== null) {
      successes.push(completed);
    }
    for (const condition of status?.conditions ?? []) {
      if (condition.status !== "True") {
        continue;
      }
      const at = timestamp(
        condition.lastTransitionTime ?? meta.creationTimestamp,
        now
      );
      if (condition.type === "Complete") {
        successes.push(at);
      } else if (condition.type === "Failed" && at !== null) {
        failures.push(at);
      }
    }
    const started = timestamp(meta.creationTimestamp, now);
    if ((status?.active ?? 0) > 0 && started !== null && started >= created) {
      activeStarts.push(started);
    }
  }
  const latest =
    successes
      .filter((at) => at !== null && at >= created)
      .toSorted()
      .at(-1) ?? null;
  return { activeStarts, failedAt: failures.toSorted().at(-1), latest };
};

export const scheduledRun = (
  schedule: CronJob,
  jobs: readonly Job[],
  hours: number,
  now: number,
  seed: boolean
): Run => {
  const created = timestamp(schedule.metadata.creationTimestamp, now);
  if (created === null) {
    return unavailable;
  }
  const runs = jobs.filter(
    ({ metadata: meta }) =>
      ownedBy(schedule, meta) || (seed && isNasSeed(meta, created, now))
  );
  const { activeStarts, failedAt, latest } = runHistory(
    runs,
    schedule.status?.lastSuccessfulTime,
    created,
    now
  );
  if (schedule.spec.suspend === true) {
    return {
      at: latest,
      note: runNotes.suspended,
      state: "suspended-template",
    };
  }
  if (failedAt !== undefined && (latest === null || failedAt > latest)) {
    return {
      at: latest,
      note: runNotes.failed,
      state: "failed",
    };
  }
  if (latest === null && activeStarts.length > 0) {
    return {
      at: null,
      note: runNotes.firstRun,
      state: "never",
    };
  }
  const interval = hours * hour;
  const due = epoch(latest ?? created) + interval;
  if (now > due) {
    if (
      latest !== null &&
      activeStarts.some(
        (start) =>
          start >= latest &&
          epoch(start) <= due &&
          now - epoch(start) <= interval
      )
    ) {
      return {
        at: latest,
        note: runNotes.inProgress,
        state: "ok",
      };
    }
    return {
      at: latest,
      note: runNotes.overdue,
      state: "overdue",
    };
  }
  return latest === null
    ? {
        at: null,
        note: runNotes.waiting,
        state: "never",
      }
    : { at: latest, note: null, state: "ok" };
};
