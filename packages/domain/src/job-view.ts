import { DateTime, Result, Schema } from "effect";

import type { Job } from "./job.ts";

// The four states a Job row shows. A completed or failed condition wins over
// an active pod because the controller has already decided the run; a Job
// with neither and no active pod is still waiting.
export const JobViewStatus = Schema.Literals([
  "running",
  "complete",
  "failed",
  "pending",
]);
export type JobViewStatus = typeof JobViewStatus.Type;

// Whether a Job is one of the factory's runs or something else in the
// namespace. The profile is a separate, open label rather than part of this
// value so a new profile never needs a new literal here.
export const JobViewKind = Schema.Literals(["factory", "other"]);
export type JobViewKind = typeof JobViewKind.Type;

// A Job as the jobs list renders it. age and createdMs are absent when the
// creation timestamp cannot be read: a zero would claim the Job was created
// at the epoch, and sorting must put an unreadable row after every readable
// one instead of pretending it is newest. The profile is null for a
// non-factory Job, and worker Jobs, which omit the profile label, read as
// "worker".
export const JobView = Schema.Struct({
  age: Schema.NullOr(Schema.NonEmptyString),
  created: Schema.String,
  createdMs: Schema.NullOr(Schema.Finite),
  issue: Schema.NullOr(Schema.String),
  kind: JobViewKind,
  name: Schema.String,
  profile: Schema.NullOr(Schema.String),
  repo: Schema.NullOr(Schema.String),
  status: JobViewStatus,
});
export type JobView = typeof JobView.Type;

const decodeCreated = Schema.decodeUnknownResult(Schema.DateTimeUtcFromString);

const createdMillis = (created: string): number | null => {
  const parsed = Result.getOrNull(decodeCreated(created));
  return parsed === null ? null : DateTime.toEpochMillis(parsed);
};

const statusOf = (job: Job): JobViewStatus => {
  if (
    job.conditions.some((c) => c.type === "Complete" && c.status === "True")
  ) {
    return "complete";
  }
  if (job.conditions.some((c) => c.type === "Failed" && c.status === "True")) {
    return "failed";
  }
  if (job.active !== undefined && job.active > 0) {
    return "running";
  }
  return "pending";
};

const issueOf = (name: string): string | null =>
  name.match(/^factory-issue-(?<num>\d+)/u)?.groups?.num ?? null;

const kindOf = (job: Job): { kind: JobViewKind; profile: string | null } => {
  if (!job.name.startsWith("factory-")) {
    return { kind: "other", profile: null };
  }
  return {
    kind: "factory",
    profile: job.labels["factory.gwkline.io/profile"] ?? "worker",
  };
};

// Worker Jobs carry the repo in FACTORY_REPO env, which the domain Job does
// not project, so this reads the label the panel-triggered Jobs set.
const repoOf = (job: Job): string | null =>
  job.labels["factory.gwkline.io/repo"] ?? null;

const formatAge = (seconds: number): string => {
  if (seconds < 90) {
    return `${Math.round(seconds)}s`;
  }
  if (seconds < 5400) {
    return `${Math.round(seconds / 60)}m`;
  }
  if (seconds < 172_800) {
    return `${Math.round(seconds / 3600)}h`;
  }
  return `${Math.round(seconds / 86_400)}d`;
};

export const viewJob = (job: Job, now: DateTime.Utc): JobView => {
  const createdMs = createdMillis(job.created);
  const elapsedMs =
    createdMs === null ? null : DateTime.toEpochMillis(now) - createdMs;
  const age =
    elapsedMs === null || elapsedMs < 0 ? null : formatAge(elapsedMs / 1000);
  const { kind, profile } = kindOf(job);
  return {
    age,
    created: job.created,
    createdMs,
    issue: issueOf(job.name),
    kind,
    name: job.name,
    profile,
    repo: repoOf(job),
    status: statusOf(job),
  };
};
