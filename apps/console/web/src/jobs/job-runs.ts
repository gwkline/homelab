import type { CronJobInventory, JobInventory } from "@homelab/api/jobs";

export type JobOutcome = "Failed" | "Running" | "Succeeded" | "Result unknown";

export const jobOutcome = (job: JobInventory): JobOutcome => {
  if (
    job.conditions.some(
      (condition) => condition.type === "Failed" && condition.status === "True"
    )
  ) {
    return "Failed";
  }
  if (
    job.conditions.some(
      (condition) =>
        condition.type === "Complete" && condition.status === "True"
    )
  ) {
    return "Succeeded";
  }
  if ((job.active ?? 0) > 0) {
    return "Running";
  }
  if ((job.succeeded ?? 0) > 0 && job.completionTime !== null) {
    return "Succeeded";
  }
  if ((job.failed ?? 0) > 0 && job.completionTime !== null) {
    return "Failed";
  }
  return "Result unknown";
};

// Only a confirmed failure can explain why a run stopped. A failed
// attempt alone may be followed by a successful retry.
export const runFailureReason = (job: JobInventory) => {
  const failure = job.conditions.find(
    (condition) => condition.type === "Failed" && condition.status === "True"
  );
  if (failure?.reason === "BackoffLimitExceeded") {
    return "Retry limit reached";
  }
  if (failure?.reason === "DeadlineExceeded") {
    return "Time limit reached";
  }
  return null;
};

export interface CronJobRunHistory {
  readonly cronJob: CronJobInventory;
  readonly latest: JobInventory | undefined;
  readonly previous: readonly JobInventory[];
  readonly recovered: boolean;
}

export const cronJobRunsOf = (
  cronJobs: readonly CronJobInventory[],
  jobs: readonly JobInventory[]
): readonly CronJobRunHistory[] =>
  cronJobs.map((cronJob) => {
    const runs =
      cronJob.uid === null
        ? []
        : jobs.filter(
            (job) =>
              job.namespace === cronJob.namespace &&
              job.ownerKind === "CronJob" &&
              job.ownerUid === cronJob.uid
          );
    const ordered = runs.toSorted((a, b) =>
      (b.startTime ?? b.created).localeCompare(a.startTime ?? a.created)
    );
    const [latest] = ordered;
    const previous = ordered.slice(1);
    return {
      cronJob,
      latest,
      previous,
      recovered:
        latest !== undefined &&
        jobOutcome(latest) === "Succeeded" &&
        previous[0] !== undefined &&
        jobOutcome(previous[0]) === "Failed",
    };
  });

export const runDuration = (job: JobInventory) =>
  elapsedTime(job.startTime, job.completionTime);

export const elapsedTime = (start: string | null, end: string | null) => {
  if (!start || !end) {
    return "Not reported";
  }
  const seconds = Math.floor(
    (new Date(end).getTime() - new Date(start).getTime()) / 1000
  );
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "Not reported";
  }
  if (seconds < 60) {
    return `${seconds}s`;
  }
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

export const scheduleResult = (history: CronJobRunHistory, live: boolean) => {
  if (!live || !history.cronJob.uid) {
    return "History unavailable";
  }
  if (!history.latest) {
    return "No runs observed";
  }
  return history.recovered ? "Recovered" : jobOutcome(history.latest);
};

// No timezone is included in the inventory. Show the configured clock
// time without converting it to the browser's local zone.
export const dailySchedule = (expression: string) => {
  const parts =
    /^(?<minute>[0-5]?\d)\s+(?<hour>[01]?\d|2[0-3])\s+\*\s+\*\s+\*$/u.exec(
      expression.trim()
    )?.groups;
  if (!parts?.hour || !parts.minute) {
    return null;
  }
  return `Daily at ${parts.hour.padStart(2, "0")}:${parts.minute.padStart(2, "0")} (schedule time)`;
};
