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
        previous.some((job) => jobOutcome(job) === "Failed"),
    };
  });
