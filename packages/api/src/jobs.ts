import { CronJobConcurrencyPolicy } from "@homelab/domain/cronjob";
import { JobConditionStatus, JobConditionType } from "@homelab/domain/job";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { WatchStatus } from "./live.ts";

// These DTOs intentionally contain only controller status and identity. In
// particular, neither Job nor CronJob templates cross the RPC boundary.
export const JobInventory = Schema.Struct({
  active: Schema.optionalKey(Schema.Natural),
  completionTime: Schema.NullOr(Schema.String),
  conditions: Schema.Array(
    Schema.Struct({
      lastTransitionTime: Schema.String,
      reason: Schema.String,
      status: JobConditionStatus,
      type: JobConditionType,
    })
  ),
  created: Schema.String,
  failed: Schema.optionalKey(Schema.Natural),
  name: Schema.String,
  namespace: Schema.String,
  ownerKind: Schema.NullOr(Schema.String),
  ownerName: Schema.NullOr(Schema.String),
  ownerUid: Schema.NullOr(Schema.String),
  startTime: Schema.NullOr(Schema.String),
  succeeded: Schema.optionalKey(Schema.Natural),
  suspend: Schema.Boolean,
  uid: Schema.NullOr(Schema.String),
});
export type JobInventory = typeof JobInventory.Type;

export const CronJobInventory = Schema.Struct({
  activeJobs: Schema.Array(
    Schema.Struct({ name: Schema.String, uid: Schema.NullOr(Schema.String) })
  ),
  concurrencyPolicy: CronJobConcurrencyPolicy,
  created: Schema.String,
  lastScheduleTime: Schema.NullOr(Schema.String),
  lastSuccessfulTime: Schema.NullOr(Schema.String),
  manualRunAllowed: Schema.optionalKey(Schema.Boolean),
  name: Schema.String,
  namespace: Schema.String,
  schedule: Schema.String,
  suspend: Schema.Boolean,
  uid: Schema.NullOr(Schema.String),
});
export type CronJobInventory = typeof CronJobInventory.Type;

export const JobsWatch = Schema.Struct({
  cronJobStatus: WatchStatus,
  cronJobs: Schema.Array(CronJobInventory),
  jobStatus: WatchStatus,
  jobs: Schema.Array(JobInventory),
  lastUpdatedAt: Schema.NullOr(Schema.String),
  status: WatchStatus,
});
export type JobsWatch = typeof JobsWatch.Type;

export const JobsRpcs = RpcGroup.make(
  Rpc.make("WatchJobs", { stream: true, success: JobsWatch })
);
