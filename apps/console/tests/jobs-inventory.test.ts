import { it } from "@effect/vitest";
import type { CronJob } from "@homelab/domain/cronjob";
import type { Job } from "@homelab/domain/job";
import { assert } from "vitest";

import {
  cronJobInventoryOf,
  jobInventoryOf,
} from "../server/src/feeds/jobs/jobs-state.ts";

it("projects Job status and owner identity without template or labels", () => {
  const row = jobInventoryOf({
    active: 0,
    completionTime: null,
    conditions: [
      {
        lastTransitionTime: "2026-12-01T00:00:00Z",
        message: "private detail is not projected",
        reason: "BackoffLimitExceeded",
        status: "True",
        type: "Failed",
      },
    ],
    created: "2026-12-01T00:00:00Z",
    failed: 0,
    images: ["private-registry/internal:secret-tag"],
    labels: { "sensitive.example/key": "sensitive-value" },
    name: "synthetic-job",
    namespace: "sandbox",
    owner: "scheduled-task",
    ownerKind: "CronJob",
    ownerUid: "cron-uid",
    uid: "job-uid",
    startTime: null,
    succeeded: 0,
    suspend: false,
  } satisfies Job);

  assert.equal(row.active, 0);
  assert.equal(row.failed, 0);
  assert.equal(row.succeeded, 0);
  assert.equal(row.ownerUid, "cron-uid");
  assert.notProperty(row, "images");
  assert.notProperty(row, "labels");
  assert.notProperty(row.conditions[0], "message");
  assert.notInclude(JSON.stringify(row), "sensitive-value");
  assert.notInclude(JSON.stringify(row), "private-registry");
});

it("keeps CronJob reported timestamps and active references without its template", () => {
  const cron = {
    metadata: {
      creationTimestamp: "2026-12-01T00:00:00Z",
      name: "synthetic-cron",
      namespace: "sandbox",
      uid: "cron-uid",
      annotations: { sensitive: "sensitive-value" },
    },
    spec: {
      schedule: "15 2 * * *",
      suspend: true,
      concurrencyPolicy: "Forbid",
      jobTemplate: {
        spec: {
          template: {
            spec: {
              containers: [
                {
                  env: [{ name: "TOKEN", value: "do-not-project" }],
                  name: "fixture",
                },
              ],
              restartPolicy: "Never",
            },
          },
        },
      },
    },
    status: {
      active: [{ name: "synthetic-job", uid: "job-uid" }],
      lastScheduleTime: "2026-12-08T02:15:00Z",
      lastSuccessfulTime: "2026-12-08T02:17:00Z",
    },
  } satisfies CronJob;
  const row = cronJobInventoryOf(cron);

  assert.equal(row.schedule, "15 2 * * *");
  assert.equal(row.suspend, true);
  assert.equal(row.lastScheduleTime, "2026-12-08T02:15:00Z");
  assert.equal(row.lastSuccessfulTime, "2026-12-08T02:17:00Z");
  assert.deepEqual(row.activeJobs, [{ name: "synthetic-job", uid: "job-uid" }]);
  assert.notInclude(JSON.stringify(row), "sensitive-value");
  assert.notInclude(JSON.stringify(row), "do-not-project");
});
