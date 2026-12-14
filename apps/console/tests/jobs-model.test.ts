import type { TimelineEvent } from "@homelab/api/events";
import type { PodSummary } from "@homelab/domain/pod";
import { CRONJOBS } from "@homelab/fixtures/kinds/cronjob";
import { JOBS } from "@homelab/fixtures/kinds/job";
import { describe, expect, it } from "vitest";

import { activityOf, matchesActivity } from "../web/src/jobs/jobs-model.ts";

const pod = (patch: Partial<PodSummary> = {}): PodSummary => ({
  created: "2026-12-09T00:00:00Z",
  name: "fixture-pod",
  namespace: "sandbox",
  nodeName: null,
  owners: [
    { controller: true, kind: "Job", name: "fixture-job", uid: "job-uid" },
  ],
  phase: "Running",
  readyContainers: 1,
  restarts: 0,
  totalContainers: 1,
  uid: "pod-uid",
  waitingReason: null,
  ...patch,
});

const event = (patch: Partial<TimelineEvent> = {}): TimelineEvent => ({
  count: 1,
  firstObservedAt: "2026-12-09T00:00:00Z",
  involvedKind: "Job",
  involvedName: "fixture-job",
  involvedNamespace: "sandbox",
  involvedUid: "job-uid",
  lastObservedAt: "2026-12-09T00:00:00Z",
  namespace: "sandbox",
  reason: "BackoffLimitExceeded",
  type: "Warning",
  uid: "event-uid",
  ...patch,
});

describe("observed batch activity", () => {
  it("uses UID plus namespace and kind, and preserves reported Job and CronJob evidence", () => {
    const job = JOBS.find((item) => item.failed !== undefined);
    const cronJob = CRONJOBS.find(
      (item) => item.metadata.name === "factory-orchestrator"
    );
    expect(job).toBeDefined();
    if (!job) {
      return;
    }
    expect(cronJob).toBeDefined();
    if (!cronJob) {
      return;
    }
    const podReport = pod({
      name: "worker-run-pod",
      namespace: job.namespace,
      owners: [
        {
          controller: true,
          kind: "Job",
          name: job.name,
          uid: "reported-job-uid",
        },
      ],
    });
    const reports: TimelineEvent[] = [
      event({
        involvedName: job.name,
        involvedNamespace: job.namespace,
        involvedUid: "reported-job-uid",
      }),
      event({
        uid: "cron-event",
        involvedKind: "CronJob",
        involvedName: cronJob.metadata.name,
        involvedNamespace: cronJob.metadata.namespace,
        involvedUid: "reported-cron-uid",
        reason: "SawActiveJob",
        type: "Normal",
      }),
    ];
    const groups = activityOf([podReport], reports);
    expect(groups).toHaveLength(2);
    const cronGroup = groups.find((group) => group.kind === "CronJob");
    expect(cronGroup).toBeDefined();
    if (!cronGroup) {
      return;
    }
    expect(cronGroup).toMatchObject({
      kind: "CronJob",
      name: "factory-orchestrator",
      uid: "reported-cron-uid",
      events: [{ reason: "SawActiveJob" }],
    });
    expect(groups.find((group) => group.kind === "Job")).toMatchObject({
      name: job.name,
      pods: [podReport],
      events: [{ reason: "BackoffLimitExceeded" }],
    });
    expect(JSON.stringify(groups)).not.toContain("ghcr.io");
    expect(matchesActivity(cronGroup, "activejob", undefined, "normal")).toBe(
      true
    );
  });

  it("does not merge name collisions, missing UIDs, or stale event targets", () => {
    const groups = activityOf(
      [
        pod({
          name: "pod-a",
          uid: "pod-a",
          owners: [
            { controller: true, kind: "Job", name: "same", uid: "uid-a" },
          ],
        }),
        pod({
          name: "pod-b",
          uid: "pod-b",
          owners: [
            { controller: true, kind: "Job", name: "same", uid: "uid-b" },
          ],
        }),
        pod({
          name: "pod-no-uid",
          uid: "pod-no-uid",
          owners: [{ controller: true, kind: "Job", name: "same", uid: null }],
        }),
      ],
      [
        event({
          uid: "event-no-object-uid",
          involvedUid: null,
          involvedName: "same",
        }),
        event({
          uid: "event-deleted-owner",
          involvedUid: "deleted-uid",
          involvedName: "gone",
        }),
      ]
    );
    expect(groups).toHaveLength(5);
    expect(new Set(groups.map((group) => group.key)).size).toBe(5);
    const [firstGroup] = groups;
    expect(firstGroup).toBeDefined();
    if (!firstGroup) {
      return;
    }
    expect(matchesActivity(firstGroup, "absent")).toBe(false);
  });
});

it("keeps the real Job/CronJob fixtures representative without exposing templates", () => {
  expect(
    JOBS.some(
      (job) =>
        job.failed === 1 &&
        job.conditions.some((condition) => condition.type === "Failed") &&
        job.completionTime !== null
    )
  ).toBe(true);
  expect(
    CRONJOBS.some((cronJob) => cronJob.spec.schedule === "*/10 * * * *")
  ).toBe(true);
  expect(CRONJOBS.some((cronJob) => cronJob.spec.suspend === true)).toBe(true);
});
