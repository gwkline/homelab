import { Schema } from "effect";

const Replicas = Schema.NullOr(Schema.Natural);

const PersonalWorkload = Schema.Struct({
  desired: Replicas,
  name: Schema.String,
  namespace: Schema.String,
  observedAt: Schema.NullOr(Schema.String),
  ready: Replicas,
  state: Schema.Literals(["ready", "degraded", "unknown"]),
});
export type PersonalWorkload = typeof PersonalWorkload.Type;

// Present only on evidence collected from the personal allowlist, which never
// covers the whole cluster.
export const PersonalCoverage = Schema.Struct({
  observedAt: Schema.String,
  scope: Schema.Literal("personal"),
  workloads: Schema.Array(PersonalWorkload),
});
export type PersonalCoverage = typeof PersonalCoverage.Type;

export const expiredCoverage = (
  coverage: PersonalCoverage
): PersonalCoverage => ({
  ...coverage,
  workloads: coverage.workloads.map((workload) => ({
    ...workload,
    state: "unknown",
  })),
});

export const expire = <A extends { readonly coverage?: PersonalCoverage }>(
  snapshot: A
): A =>
  snapshot.coverage
    ? { ...snapshot, coverage: expiredCoverage(snapshot.coverage) }
    : snapshot;

// Partial coverage cannot support any per-machine assessment.
export const hostless = Schema.makeFilter(
  ({
    coverage,
    hosts,
  }: {
    readonly coverage?: PersonalCoverage;
    readonly hosts: readonly unknown[];
  }) => coverage === undefined || hosts.length === 0
);
