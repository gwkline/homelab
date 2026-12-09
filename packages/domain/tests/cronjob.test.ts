import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { CronJob, CronJobConcurrencyPolicy } from "../src/cronjob.ts";

const decode = (input: unknown) => Schema.decodeUnknownResult(CronJob)(input);
const encode = Schema.encodeSync(CronJob);

// Projections of the CronJobs this cluster runs, with the live
// suspension readings from docs/security-audit-2026-11-19.md; the
// fixtures live in cronjob-samples.ts to keep this file readable.
import { collector, deployer } from "./cronjob-samples.ts";

const samples = [collector, deployer];

const withSpec = (spec: Record<string, unknown>) => ({
  ...collector,
  spec: { ...collector.spec, ...spec },
});

const withJobSpec = (jobSpec: Record<string, unknown>) => ({
  ...collector,
  spec: {
    ...collector.spec,
    jobTemplate: {
      spec: { ...collector.spec.jobTemplate.spec, ...jobSpec },
    },
  },
});

const withTemplateSpec = (templateSpec: Record<string, unknown>) => ({
  ...collector,
  spec: {
    ...collector.spec,
    jobTemplate: {
      spec: {
        ...collector.spec.jobTemplate.spec,
        template: {
          ...collector.spec.jobTemplate.spec.template,
          spec: {
            ...collector.spec.jobTemplate.spec.template.spec,
            ...templateSpec,
          },
        },
      },
    },
  },
});

it("the cluster's CronJobs decode into the domain shape", () => {
  for (const sample of samples) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.metadata.name);
    assert.deepEqual<unknown>(Result.getOrThrow(decoded), sample);
  }
});

it("a suspended CronJob keeps the live suspension and last success", () => {
  const decoded = Result.getOrThrow(decode(deployer));
  assert.isTrue(decoded.spec.suspend);
  assert.equal(decoded.status?.lastSuccessfulTime, "2026-11-18T07:00:57Z");
});

it("a CronJob the controller has not observed yet has no invented status", () => {
  const { status: _status, ...fresh } = collector;
  const decoded = Result.getOrThrow(decode(fresh));

  assert.isUndefined(decoded.status);
  assert.isUndefined(decoded.spec.timeZone);
  assert.isUndefined(decoded.metadata.annotations);
  assert.isUndefined(decoded.spec.jobTemplate.metadata);
});

it("every concurrency policy the API defines decodes", () => {
  for (const policy of CronJobConcurrencyPolicy.literals) {
    const decoded = decode(withSpec({ concurrencyPolicy: policy }));
    assert.isTrue(Result.isSuccess(decoded), policy);
    assert.equal(Result.getOrThrow(decoded).spec.concurrencyPolicy, policy);
  }
});

it("the job template's enumerated fields decode their literals", () => {
  const sample = withJobSpec({
    completionMode: "Indexed",
    completions: 2,
    parallelism: 1,
    podFailurePolicy: {
      rules: [
        { action: "FailJob", onExitCodes: { operator: "In", values: [1, 2] } },
        {
          action: "Ignore",
          onPodConditions: [{ status: "True", type: "DisruptionTarget" }],
        },
      ],
    },
    podReplacementPolicy: "Failed",
    suspend: true,
    template: {
      ...collector.spec.jobTemplate.spec.template,
      spec: {
        ...collector.spec.jobTemplate.spec.template.spec,
        initContainers: [
          { image: "ghcr.io/gwkline/homelab/factory:sha-x", name: "clone" },
        ],
        priorityClassName: "homelab-batch",
        restartPolicy: "OnFailure",
      },
    },
  });

  const decoded = Result.getOrThrow(decode(sample));

  assert.equal(decoded.spec.jobTemplate.spec.completionMode, "Indexed");
  assert.equal(decoded.spec.jobTemplate.spec.podReplacementPolicy, "Failed");
  assert.equal(
    decoded.spec.jobTemplate.spec.podFailurePolicy?.rules[0]?.action,
    "FailJob"
  );
  assert.equal(
    decoded.spec.jobTemplate.spec.podFailurePolicy?.rules[0]?.onExitCodes
      ?.operator,
    "In"
  );
  assert.equal(
    decoded.spec.jobTemplate.spec.podFailurePolicy?.rules[1]
      ?.onPodConditions?.[0]?.status,
    "True"
  );
  assert.equal(
    decoded.spec.jobTemplate.spec.template.spec.restartPolicy,
    "OnFailure"
  );
  assert.equal(
    decoded.spec.jobTemplate.spec.template.spec.initContainers?.[0]?.name,
    "clone"
  );
});

it("values the API never writes are rejected", () => {
  const rejected: readonly (readonly [string, unknown])[] = [
    [
      "unknown concurrency policy",
      withSpec({ concurrencyPolicy: "Sometimes" }),
    ],
    ["lowercase concurrency policy", withSpec({ concurrencyPolicy: "forbid" })],
    ["unknown completion mode", withJobSpec({ completionMode: "Parallel" })],
    [
      "unknown restart policy",
      withTemplateSpec({ restartPolicy: "Sometimes" }),
    ],
    [
      "unknown replacement policy",
      withJobSpec({ podReplacementPolicy: "Sometimes" }),
    ],
    [
      "unknown failure action",
      withJobSpec({ podFailurePolicy: { rules: [{ action: "Retry" }] } }),
    ],
    [
      "unknown exit-code operator",
      withJobSpec({
        podFailurePolicy: {
          rules: [
            {
              action: "FailJob",
              onExitCodes: { operator: "Equal", values: [1] },
            },
          ],
        },
      }),
    ],
    [
      "unknown condition status",
      withJobSpec({
        podFailurePolicy: {
          rules: [
            {
              action: "Ignore",
              onPodConditions: [{ status: "Maybe", type: "DisruptionTarget" }],
            },
          ],
        },
      }),
    ],
    ["suspend as a string", withSpec({ suspend: "true" })],
  ];

  for (const [label, sample] of rejected) {
    assert.isTrue(Result.isFailure(decode(sample)), label);
  }
});

it("an impossible count is an issue, not a clamped number", () => {
  for (const patch of [
    { startingDeadlineSeconds: -1 },
    { startingDeadlineSeconds: 1.5 },
    { failedJobsHistoryLimit: -1 },
    { successfulJobsHistoryLimit: 2.5 },
  ]) {
    assert.isTrue(
      Result.isFailure(decode(withSpec(patch))),
      JSON.stringify(patch)
    );
  }
});

it("a missing schedule or job template is rejected", () => {
  const { schedule: _schedule, ...withoutSchedule } = collector.spec;
  assert.isTrue(
    Result.isFailure(decode({ ...collector, spec: withoutSchedule }))
  );

  const { jobTemplate: _jobTemplate, ...withoutTemplate } = collector.spec;
  assert.isTrue(
    Result.isFailure(decode({ ...collector, spec: withoutTemplate }))
  );
});

it("CronJobs round-trip through decode and encode", () => {
  for (const sample of samples) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual<unknown>(encode(decoded), sample);
  }
});
