import { Schema } from "effect";

const Version = Schema.Literal("1");
const Id = Schema.NonEmptyString;
const WorkloadKey = Schema.String.check(
  Schema.isPattern(/^[^/]+\/[^/]+\/[^/]+$/u)
);
const WorkloadClass = Schema.Literals([
  "platform",
  "stateless-replicated",
  "node-local-state",
  "interactive-work",
  "trusted-isolated-work-builds",
  "discretionary-compute",
  "desktop-only",
]);
const HardRestrictions = Schema.Struct({
  approvedRole: Schema.optionalKey(
    Schema.Literals(["model-jobs", "isolated-work"])
  ),
  boundedBatch: Schema.optionalKey(Schema.Literal(true)),
  existingOnly: Schema.optionalKey(Schema.Literal(true)),
  outsideCluster: Schema.optionalKey(Schema.Literal(true)),
  pinnedException: Schema.optionalKey(
    Schema.Literals(["work-t3", "nas", "gpu", "desktop-only-docker"])
  ),
  trustBoundary: Schema.optionalKey(
    Schema.Literals(["general", "work-t3", "nas-local", "isolated-synthetic"])
  ),
});
const WorkloadPolicy = Schema.Struct({
  hardRestrictions: HardRestrictions,
  preferences: Schema.Array(
    Schema.Literals(["prefer-new-capacity", "spread-by-host"])
  ),
  workloadClass: WorkloadClass,
});
export const SchedulingPolicy = Schema.Struct({
  schemaVersion: Version,
  workloads: Schema.Record(Schema.String, WorkloadPolicy).check(
    Schema.makeFilter((workloads) =>
      Object.keys(workloads).every(Schema.is(WorkloadKey))
    )
  ),
});
export type SchedulingPolicy = typeof SchedulingPolicy.Type;

const FitOutcome = Schema.Literals([
  "currently-ready",
  "host-redundant",
  "schedulable-after-recovery",
  "pinned-outage",
  "insufficient",
  "unknown",
]);
const ResourceHeadroom = Schema.Record(
  Schema.NonEmptyString,
  Schema.NullOr(Schema.Natural)
);
const Placement = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("witness"),
    remainingByHost: Schema.Record(Id, ResourceHeadroom),
    replicas: Schema.Array(
      Schema.Struct({
        hostId: Id,
        replicaIndex: Schema.Natural,
        workload: WorkloadKey,
      })
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("indeterminate"),
    reason: Schema.Literals(["missing-evidence", "search-bound", "no-fit"]),
  }),
]);
const Readiness = Schema.Literals(["ready", "not-ready", "unknown"]);
const Scenario = Schema.Struct({
  excludedHostId: Schema.NullOr(Id),
  placement: Placement,
  recoveryPlacement: Schema.optionalKey(Placement),
  schedulability: Schema.Literals(["fits", "does-not-fit", "unknown"]),
  workloads: Schema.Record(
    WorkloadKey,
    Schema.Struct({
      backendReadiness: Readiness,
      desiredReplicas: Schema.Natural,
      ingressReadiness: Readiness,
      observedCoLocated: Schema.NullOr(Schema.Boolean),
      observedReadyByHost: Schema.NullOr(Schema.Record(Id, Schema.Natural)),
      outcome: FitOutcome,
      schedulability: Schema.Literals(["fits", "does-not-fit", "unknown"]),
      witnessCoLocated: Schema.NullOr(Schema.Boolean),
    })
  ),
});

export const CapacityReport = Schema.Struct({
  current: Scenario,
  disruptionBudgets: Schema.Array(
    Schema.Struct({
      maxUnavailable: Schema.optionalKey(
        Schema.Union([Schema.Natural, Schema.String])
      ),
      minAvailable: Schema.optionalKey(
        Schema.Union([Schema.Natural, Schema.String])
      ),
      name: Id,
      namespace: Id,
      policy: Schema.Literal("voluntary-disruption-only"),
    })
  ),
  hostLoss: Schema.Array(Scenario),
  schedulerParity: Schema.Literal(false),
  schemaVersion: Version,
});
export type CapacityReport = typeof CapacityReport.Type;
