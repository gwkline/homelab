// The Job kind in one file: the batch/v1 object as the API sends it, the
// decode into the domain projection, and the spec the registry serves
// through the generic list-and-watch. A kind never opens a connection.
import { Job, JobCompletionMode, JobCondition } from "@homelab/domain/job";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// A Job as the API sends it, reduced to what the domain reads. The status
// counters are omitempty, so they stay optional and absent rather than
// becoming invented zeros; the pod template and the metadata the API always
// writes are required, because a stripped object is malformed rather than a
// Job that has not run yet.
const JobJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    name: Schema.String,
    namespace: Schema.String,
    ownerReferences: Schema.optional(
      Schema.Array(
        Schema.Struct({
          controller: Schema.optional(Schema.Boolean),
          kind: Schema.String,
          name: Schema.String,
          uid: Schema.optional(Schema.String),
        })
      )
    ),
    uid: Schema.optional(Schema.String),
  }),
  spec: Schema.Struct({
    activeDeadlineSeconds: Schema.optional(Schema.Natural),
    backoffLimit: Schema.optional(Schema.Natural),
    completionMode: Schema.optional(JobCompletionMode),
    completions: Schema.optional(Schema.Natural),
    parallelism: Schema.optional(Schema.Natural),
    // An omitted suspend flag is the API's default, not suspended.
    suspend: Schema.optional(Schema.Boolean),
    template: Schema.Struct({
      spec: Schema.Struct({
        containers: Schema.Array(Schema.Struct({ image: Schema.String })),
      }),
    }),
    ttlSecondsAfterFinished: Schema.optional(Schema.Natural),
  }),
  // A newly created Job has no status until the controller observes it.
  status: Schema.optional(
    Schema.Struct({
      active: Schema.optional(Schema.Natural),
      completionTime: Schema.optional(Schema.String),
      conditions: Schema.optional(Schema.Array(JobCondition)),
      failed: Schema.optional(Schema.Natural),
      startTime: Schema.optional(Schema.String),
      succeeded: Schema.optional(Schema.Natural),
    })
  ),
});

type ApiJob = typeof JobJson.Type;

// The controlling owner reference is the CronJob that created this run; an
// ad-hoc Job has no controller, so its owner is the honest null rather than
// the name of some non-controlling reference.
const ownerOf = (json: ApiJob) =>
  json.metadata.ownerReferences?.find((owner) => owner.controller === true);

// The pure projection from the decoded API object to the domain aggregate.
// Counters the API omits stay absent; the two timestamps become null because
// the domain reads "not finished yet" as null rather than a fabricated time.
// oxlint-disable-next-line complexity -- this decoder projection keeps omitted API fields explicit.
const jobFromJson = (json: ApiJob): Job => {
  const status = json.status ?? {};
  const { spec } = json;
  const owner = ownerOf(json);
  return {
    ...(status.active === undefined ? {} : { active: status.active }),
    ...(spec.activeDeadlineSeconds === undefined
      ? {}
      : { activeDeadlineSeconds: spec.activeDeadlineSeconds }),
    ...(spec.backoffLimit === undefined
      ? {}
      : { backoffLimit: spec.backoffLimit }),
    ...(spec.completionMode === undefined
      ? {}
      : { completionMode: spec.completionMode }),
    completionTime: status.completionTime ?? null,
    ...(spec.completions === undefined
      ? {}
      : { completions: spec.completions }),
    conditions: status.conditions ?? [],
    created: json.metadata.creationTimestamp,
    ...(status.failed === undefined ? {} : { failed: status.failed }),
    images: spec.template.spec.containers.map((container) => container.image),
    labels: json.metadata.labels ?? {},
    name: json.metadata.name,
    namespace: json.metadata.namespace,
    owner: owner?.name ?? null,
    ...(owner?.kind === undefined ? {} : { ownerKind: owner.kind }),
    ...(owner?.uid === undefined ? {} : { ownerUid: owner.uid }),
    ...(json.metadata.uid === undefined ? {} : { uid: json.metadata.uid }),
    ...(spec.parallelism === undefined
      ? {}
      : { parallelism: spec.parallelism }),
    startTime: status.startTime ?? null,
    ...(status.succeeded === undefined ? {} : { succeeded: status.succeeded }),
    suspend: spec.suspend ?? false,
    ...(spec.ttlSecondsAfterFinished === undefined
      ? {}
      : { ttlSecondsAfterFinished: spec.ttlSecondsAfterFinished }),
  };
};

// The boundary decode: the API contract first, then the domain schema, so an
// impossible reading becomes a typed failure instead of a value the UI would
// have to distrust.
export const decodeJob = (json: unknown): Effect.Effect<Job, KubernetesError> =>
  Effect.flatMap(
    Schema.decodeUnknownEffect(JobJson)(json).pipe(
      Effect.mapError(() =>
        kubernetesError("decode", "a job object did not match the API contract")
      )
    ),
    (api) =>
      Schema.decodeEffect(Job)(jobFromJson(api)).pipe(
        Effect.mapError(() =>
          kubernetesError(
            "decode",
            "a job object carried a reading the domain cannot represent"
          )
        )
      )
  );

export const jobSpec: KindSpec<Job> = {
  decode: decodeJob,
  name: "jobs",
  path: "/apis/batch/v1/jobs",
};

registerKind(jobSpec);
