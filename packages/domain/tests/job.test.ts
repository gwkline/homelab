import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { Job } from "../src/job.ts";

const decode = Schema.decodeUnknownResult(Job);
const encode = Schema.encodeSync(Job);

// Projections of Jobs the cluster creates from deploy/factory and its
// profiles: a CronJob-owned orchestrator run, a worker run, a run that
// exhausted its retries, and a suspended ad-hoc Job. The timestamps stand
// in for the API's metadata and status times on those objects.
const orchestratorRun = {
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
} as const;

const workerRun = {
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
} as const;

const completedRun = {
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
} as const;

const failedRun = {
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
    "factory.gwkline.io/issue": "53",
    "factory.gwkline.io/profile": "code-pr",
  },
  name: "factory-issue-53-1796776267",
  namespace: "sandbox",
  owner: null,
  startTime: "2026-12-09T00:31:09Z",
  suspend: false,
  ttlSecondsAfterFinished: 86_400,
} as const;

const suspendedRun = {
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
} as const;

const samples = [
  orchestratorRun,
  workerRun,
  completedRun,
  failedRun,
  suspendedRun,
];

it("decodes the cluster's Job projections", () => {
  for (const sample of samples) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.name);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("a job with no reported counters leaves them absent, never zero", () => {
  const pending = {
    completionTime: null,
    conditions: [],
    created: "2026-12-09T00:31:07Z",
    images: [],
    labels: {},
    name: "factory-issue-54-1796776267",
    namespace: "sandbox",
    owner: null,
    startTime: null,
    suspend: false,
  };
  const decoded = Result.getOrThrow(decode(pending));
  assert.isUndefined(decoded.active);
  assert.isUndefined(decoded.succeeded);
  assert.isUndefined(decoded.failed);
  assert.isUndefined(decoded.completions);
  assert.isUndefined(decoded.parallelism);
  assert.isUndefined(decoded.completionMode);
  assert.isUndefined(decoded.backoffLimit);
  assert.isUndefined(decoded.ttlSecondsAfterFinished);
});

it("a completed job decodes its terminal condition and count", () => {
  const decoded = Result.getOrThrow(decode(completedRun));
  assert.equal(decoded.conditions[0]?.type, "Complete");
  assert.equal(decoded.conditions[0]?.status, "True");
  assert.equal(decoded.succeeded, 1);
  assert.isUndefined(decoded.active);
});

it("a failed job decodes the reason it stopped retrying", () => {
  const decoded = Result.getOrThrow(decode(failedRun));
  assert.equal(decoded.conditions[0]?.reason, "BackoffLimitExceeded");
  assert.equal(decoded.failed, 1);
});

it("an indexed job keeps its completion mode and parallelism", () => {
  const decoded = Result.getOrThrow(decode(suspendedRun));
  assert.equal(decoded.completionMode, "Indexed");
  assert.equal(decoded.parallelism, 2);
  assert.equal(decoded.completions, 4);
  assert.isTrue(decoded.suspend);
});

it("an unknown condition status is rejected, never carried as a string", () => {
  const decoded = decode({
    ...completedRun,
    conditions: [{ ...completedRun.conditions[0], status: "Completed" }],
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("an unknown condition type is rejected", () => {
  const decoded = decode({
    ...completedRun,
    conditions: [{ ...completedRun.conditions[0], type: "Done" }],
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("an unknown completion mode is rejected", () => {
  const decoded = decode({ ...completedRun, completionMode: "Parallel" });
  assert.isTrue(Result.isFailure(decoded));
});

it("an impossible count is rejected rather than clamped", () => {
  for (const count of [-1, 1.5]) {
    for (const field of [
      "active",
      "succeeded",
      "failed",
      "completions",
      "parallelism",
      "backoffLimit",
    ]) {
      const decoded = decode({ ...completedRun, [field]: count });
      assert.isTrue(Result.isFailure(decoded), `${field}=${count}`);
    }
  }
});

it("a missing required field is rejected", () => {
  for (const sample of [
    { ...completedRun, completionTime: undefined },
    { ...completedRun, conditions: undefined },
    { ...completedRun, created: undefined },
    { ...completedRun, images: undefined },
    { ...completedRun, labels: undefined },
    { ...completedRun, name: undefined },
    { ...completedRun, namespace: undefined },
    { ...completedRun, owner: undefined },
    { ...completedRun, startTime: undefined },
    { ...completedRun, suspend: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("jobs round-trip through decode and encode", () => {
  for (const sample of samples) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(encode(decoded), sample);
  }
});
