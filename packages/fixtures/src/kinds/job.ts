import type { Job } from "@homelab/domain/job";

// The Jobs the fixture world runs, projected exactly as the console's
// decoder projects a live run: the factory CronJobs' orchestrator runs, an
// ad-hoc worker for issue 53, a completed run, one that exhausted its
// retries, and an indexed reindex a maintainer suspended. Counters the API
// omits before the controller reports them stay absent, never zero.
export const JOBS: readonly Job[] = [
  {
    active: 1,
    activeDeadlineSeconds: 3900,
    backoffLimit: 0,
    completionMode: "NonIndexed",
    completionTime: null,
    completions: 1,
    conditions: [],
    created: "2026-12-09T00:20:00Z",
    images: ["ghcr.io/gwkline/homelab/factory/orchestrator:latest"],
    labels: {
      "app.kubernetes.io/name": "factory",
      "factory.gwkline.io/component": "orchestrator",
    },
    name: "factory-orchestrator-29321400",
    namespace: "sandbox",
    owner: "factory-orchestrator",
    parallelism: 1,
    startTime: "2026-12-09T00:20:02Z",
    suspend: false,
    ttlSecondsAfterFinished: 86_400,
  },
  {
    active: 1,
    activeDeadlineSeconds: 3600,
    backoffLimit: 0,
    completionMode: "NonIndexed",
    completionTime: null,
    completions: 1,
    conditions: [],
    created: "2026-12-09T00:31:07Z",
    images: ["ghcr.io/gwkline/homelab/factory/worker:latest"],
    labels: {
      "factory.gwkline.io/issue": "53",
      "factory.gwkline.io/profile": "code-pr",
    },
    name: "factory-issue-53-1796776267",
    namespace: "sandbox",
    owner: null,
    parallelism: 1,
    startTime: "2026-12-09T00:31:09Z",
    suspend: false,
    ttlSecondsAfterFinished: 86_400,
  },
  {
    activeDeadlineSeconds: 3600,
    backoffLimit: 0,
    completionMode: "NonIndexed",
    completionTime: "2026-12-09T00:58:44Z",
    completions: 1,
    conditions: [
      {
        lastTransitionTime: "2026-12-09T00:58:44Z",
        message: "Job completed",
        reason: "CompletionsReached",
        status: "True",
        type: "Complete",
      },
    ],
    created: "2026-12-09T00:20:00Z",
    images: ["ghcr.io/gwkline/homelab/factory/orchestrator:latest"],
    labels: {
      "app.kubernetes.io/name": "factory",
      "factory.gwkline.io/component": "orchestrator",
    },
    name: "factory-orchestrator-29321390",
    namespace: "sandbox",
    owner: "factory-orchestrator",
    startTime: "2026-12-09T00:20:02Z",
    succeeded: 1,
    suspend: false,
    ttlSecondsAfterFinished: 86_400,
  },
  {
    activeDeadlineSeconds: 3600,
    backoffLimit: 0,
    completionMode: "NonIndexed",
    completionTime: "2026-12-09T00:47:31Z",
    completions: 1,
    conditions: [
      {
        lastTransitionTime: "2026-12-09T00:47:31Z",
        message: "Job has reached the specified backoff limit",
        reason: "BackoffLimitExceeded",
        status: "True",
        type: "Failed",
      },
    ],
    created: "2026-12-09T00:31:07Z",
    failed: 1,
    images: ["ghcr.io/gwkline/homelab/factory/worker:latest"],
    labels: {
      "factory.gwkline.io/issue": "52",
      "factory.gwkline.io/profile": "code-pr",
    },
    name: "factory-issue-52-1796776267",
    namespace: "sandbox",
    owner: null,
    startTime: "2026-12-09T00:31:09Z",
    suspend: false,
    ttlSecondsAfterFinished: 86_400,
  },
  {
    // An indexed maintenance reindex paused by a maintainer: the spec holds
    // the index count and parallelism, and the Suspended condition records
    // the pause while no pod runs.
    activeDeadlineSeconds: 600,
    backoffLimit: 2,
    completionMode: "Indexed",
    completionTime: null,
    completions: 4,
    conditions: [
      {
        lastTransitionTime: "2026-12-09T00:12:00Z",
        message: "Job suspended",
        reason: "Suspended",
        status: "True",
        type: "Suspended",
      },
    ],
    created: "2026-12-09T00:05:00Z",
    images: ["ghcr.io/gwkline/homelab/factory/worker:latest"],
    labels: {},
    name: "maintenance-reindex",
    namespace: "sandbox",
    owner: null,
    parallelism: 2,
    startTime: null,
    suspend: true,
  },
];
