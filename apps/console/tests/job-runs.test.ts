import type { CronJobInventory, JobInventory } from "@homelab/api/jobs";
import { describe, expect, it } from "vitest";

import {
  cronJobRunsOf,
  dailySchedule,
  jobOutcome,
  runFailureReason,
  scheduleResult,
  runDuration,
} from "../web/src/jobs/job-runs.ts";

const cron: CronJobInventory = {
  activeJobs: [],
  concurrencyPolicy: "Forbid",
  created: "2026-01-01T00:00:00Z",
  lastScheduleTime: null,
  lastSuccessfulTime: null,
  name: "worker",
  namespace: "ops",
  schedule: "*/10 * * * *",
  suspend: false,
  uid: "cron-uid",
};

const run = (options: {
  readonly at: number;
  readonly outcome: "Failed" | "Succeeded";
  readonly uid?: string;
  readonly ownerUid?: string;
}): JobInventory => ({
  completionTime: `2026-12-01T00:0${options.at}:00Z`,
  conditions: [
    {
      lastTransitionTime: `2026-12-01T00:0${options.at}:00Z`,
      reason:
        options.outcome === "Failed" ? "BackoffLimitExceeded" : "Completed",
      status: "True",
      type: options.outcome === "Failed" ? "Failed" : "Complete",
    },
  ],
  created: `2026-12-01T00:0${options.at}:00Z`,
  ...(options.outcome === "Failed" ? { failed: 1 } : {}),
  name: `worker-${options.at}`,
  namespace: "ops",
  ownerKind: "CronJob",
  ownerName: "worker",
  ownerUid: options.ownerUid ?? "cron-uid",
  startTime: `2026-12-01T00:0${options.at}:00Z`,
  ...(options.outcome === "Succeeded" ? { succeeded: 1 } : {}),
  suspend: false,
  uid: options.uid ?? `job-${options.at}`,
});

describe("CronJob run history", () => {
  it("does not call retry attempts a terminal failure", () => {
    expect(
      jobOutcome({
        ...run({ at: 1, outcome: "Failed" }),
        active: 1,
        completionTime: null,
        conditions: [],
      })
    ).toBe("Running");
  });

  it("shows recovery when the latest UID-owned run succeeds after failures", () => {
    const jobs = [
      run({ at: 1, outcome: "Failed" }),
      run({ at: 2, outcome: "Failed" }),
      run({ at: 3, outcome: "Failed" }),
      run({ at: 4, outcome: "Succeeded" }),
      run({ at: 5, outcome: "Failed", ownerUid: "another-cron-uid" }),
    ];
    const [history] = cronJobRunsOf([cron], jobs);
    expect(history?.recovered).toBe(true);
    expect(history && scheduleResult(history, true)).toBe("Recovered");
    expect(history?.latest?.uid).toBe("job-4");
    expect(history?.previous.map(jobOutcome)).toEqual([
      "Failed",
      "Failed",
      "Failed",
    ]);
  });

  it("returns to succeeded after the first recovery", () => {
    const [history] = cronJobRunsOf(
      [cron],
      [
        run({ at: 1, outcome: "Failed" }),
        run({ at: 2, outcome: "Succeeded" }),
        run({ at: 3, outcome: "Succeeded" }),
      ]
    );
    expect(history?.recovered).toBe(false);
    expect(history && scheduleResult(history, true)).toBe("Succeeded");
  });

  it("does not join by schedule name when controller identity is absent", () => {
    const unowned = run({
      at: 1,
      outcome: "Failed",
      ownerUid: "different-uid",
    });
    const [history] = cronJobRunsOf([{ ...cron, uid: null }], [unowned]);
    expect(history?.latest).toBeUndefined();
    expect(history?.recovered).toBe(false);
  });
});

it("keeps sparse history distinct from unavailable runs", () => {
  const [empty] = cronJobRunsOf([cron], []);
  expect(empty && scheduleResult(empty, true)).toBe("No runs observed");
  expect(empty && scheduleResult(empty, false)).toBe("History unavailable");
  const [single] = cronJobRunsOf(
    [cron],
    [run({ at: 3, outcome: "Succeeded" })]
  );
  expect(single?.previous).toHaveLength(0);
  expect(single && scheduleResult(single, true)).toBe("Succeeded");
});
it("only reports elapsed time with a valid start and finish", () => {
  const job = run({ at: 2, outcome: "Succeeded" });
  expect(runDuration(job)).toBe("0s");
  expect(runDuration({ ...job, startTime: null })).toBe("Not reported");
  expect(runDuration({ ...job, completionTime: null })).toBe("Not reported");
  expect(runDuration({ ...job, startTime: "2026-12-01T00:03:00Z" })).toBe(
    "Not reported"
  );
  expect(runDuration({ ...job, startTime: "2026-12-01T00:00:03Z" })).toBe(
    "1m 57s"
  );
});

it("describes only unambiguous daily times", () => {
  expect(dailySchedule("15 2 * * *")).toBe("Daily at 02:15 (schedule time)");
  expect(dailySchedule("*/15 * * * *")).toBeNull();
  expect(dailySchedule("0 12 * * 1")).toBeNull();
});

it("explains only confirmed failures with recognized reasons", () => {
  const job = run({ at: 1, outcome: "Failed" });
  const reason = (code: string, status: "True" | "False") =>
    runFailureReason({
      ...job,
      conditions: job.conditions.map((condition) => ({
        ...condition,
        reason: code,
        status,
      })),
    });
  expect(runFailureReason(job)).toBe("Retry limit reached");
  expect(reason("DeadlineExceeded", "True")).toBe("Time limit reached");
  expect(reason("DeadlineExceeded", "False")).toBeNull();
  expect(reason("Other", "True")).toBeNull();
});
