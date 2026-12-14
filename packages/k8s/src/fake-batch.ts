import type { CronJob } from "@homelab/domain/cronjob";
import type { Job } from "@homelab/domain/job";

// Synthetic batch inventory keeps the fixture API representative without
// importing workload templates from the broader fixture catalog.
export const fakeJobs: readonly Job[] = [
  {
    active: 0,
    completionTime: "2026-12-08T10:02:00Z",
    conditions: [
      {
        lastTransitionTime: "2026-12-08T10:02:00Z",
        message: "",
        reason: "CompletionsReached",
        status: "True",
        type: "Complete",
      },
    ],
    created: "2026-12-08T10:00:00Z",
    failed: 0,
    images: [],
    labels: {},
    name: "nightly-run-42",
    namespace: "sandbox",
    owner: "nightly-run",
    ownerKind: "CronJob",
    ownerUid: "fixture-cron-nightly",
    startTime: "2026-12-08T10:00:03Z",
    succeeded: 1,
    suspend: false,
    uid: "fixture-job-42",
  },
  {
    active: 1,
    completionTime: null,
    conditions: [],
    created: "2026-12-08T10:05:00Z",
    failed: 0,
    images: [],
    labels: {},
    name: "nightly-run-43",
    namespace: "sandbox",
    owner: "nightly-run",
    ownerKind: "CronJob",
    ownerUid: "fixture-cron-nightly",
    startTime: "2026-12-08T10:05:02Z",
    succeeded: 0,
    suspend: false,
    uid: "fixture-job-43",
  },
  {
    active: 0,
    completionTime: null,
    conditions: [
      {
        lastTransitionTime: "2026-12-08T11:00:00Z",
        message: "",
        reason: "BackoffLimitExceeded",
        status: "True",
        type: "Failed",
      },
    ],
    created: "2026-12-08T10:55:00Z",
    failed: 1,
    images: [],
    labels: {},
    name: "reindex-failed",
    namespace: "sandbox",
    owner: null,
    startTime: "2026-12-08T10:55:02Z",
    succeeded: 0,
    suspend: false,
    uid: "fixture-job-failed",
  },
];
export const fakeCronJobs: readonly CronJob[] = [
  {
    metadata: {
      creationTimestamp: "2026-12-01T00:00:00Z",
      name: "nightly-run",
      namespace: "sandbox",
      uid: "fixture-cron-nightly",
    },
    spec: {
      concurrencyPolicy: "Forbid",
      jobTemplate: {
        spec: {
          template: {
            spec: {
              containers: [{ image: "synthetic", name: "fixture" }],
              restartPolicy: "Never",
            },
          },
        },
      },
      schedule: "15 2 * * *",
      suspend: false,
    },
    status: {
      active: [
        { name: "nightly-run-43", namespace: "sandbox", uid: "fixture-job-43" },
      ],
      lastScheduleTime: "2026-12-08T02:15:00Z",
      lastSuccessfulTime: "2026-12-08T02:17:04Z",
    },
  } satisfies CronJob,
];
