import { Schema } from "effect";

export const PhaseSchema = Schema.Literals([
  "pre-drain",
  "post-drain",
  "return-to-service",
]);
export type Phase = typeof PhaseSchema.Type;
const Severity = Schema.Literals(["approval-required", "unsafe", "unknown"]);
const Verdict = Schema.Union([Schema.Literal("safe"), Severity]);
const Version = Schema.Literal("1");
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const HostId = Schema.String.check(
  Schema.isPattern(
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/u
  ),
  Schema.isMaxLength(253)
);
export const Timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/u),
  Schema.makeFilter((value) => {
    const instant = Date.parse(value);
    return (
      Number.isFinite(instant) &&
      new Date(instant).toISOString().slice(0, 19) === value.slice(0, 19)
    );
  })
);

const { Array: array, Literals: literals, Struct: struct } = Schema;
const known = <S extends Schema.Top>(schema: S) =>
  Schema.Union([schema, Schema.Literal("unknown")]);
const State = known(Schema.Boolean);
const KnownCount = known(Count);
const Timestamped = { observedAt: Timestamp };

const Fleet = struct({
  ...Timestamped,
  hosts: array(
    struct({
      id: HostId,
      observedAt: Schema.optionalKey(Timestamp),
      reachable: State,
      role: literals(["control-plane", "worker", "optional-worker"]),
    })
  ),
});
const Placement = struct({
  ...Timestamped,
  excludedHosts: array(HostId),
  status: literals(["feasible", "pinned-outage", "insufficient", "unknown"]),
});
const Quorum = struct({
  ...Timestamped,
  datastore: literals(["embedded-etcd", "standalone", "unknown"]),
  members: array(
    struct({
      healthy: State,
      id: HostId,
      started: State,
      voter: State,
    })
  ),
});
const LonghornVerdict = literals(["yes", "no", "blocked"]);
const Longhorn = Schema.Union([
  literals(["not-in-use", "unknown"]),
  struct({
    placeNow: LonghornVerdict,
    rebuildAfterHostLoss: LonghornVerdict,
    volumes: array(
      struct({
        gate: literals([
          "clear",
          "fencing-required",
          "data-loss-risk",
          "unknown",
        ]),
      })
    ),
  }),
]);
const Storage = struct({
  ...Timestamped,
  backupsOrRestores: KnownCount,
  databaseFailover: literals([
    "ready",
    "not-applicable",
    "outage-required",
    "unsafe",
    "unknown",
  ]),
  localWriters: KnownCount,
  longhorn: Longhorn,
  rebuilds: KnownCount,
  rwoNodeLocks: KnownCount,
});
const Probe = struct({
  ...Timestamped,
  status: literals(["green", "failed", "hung", "unknown"]),
});
const Probes = struct({
  api: Schema.optionalKey(Probe),
  dns: Schema.optionalKey(Probe),
  route: Schema.optionalKey(Probe),
});
const Node = struct({
  ...Timestamped,
  cordoned: State,
  drained: State,
  id: HostId,
  ready: State,
  remainingWorkloadPods: KnownCount,
});
const Disruption = struct({
  ...Timestamped,
  budgets: array(
    struct({
      disruptionsAllowed: KnownCount,
      matchedPodsOnTarget: KnownCount,
    })
  ),
});
const Operations = struct({
  ...Timestamped,
  activeCriticalSessions: KnownCount,
  activeWorkerLeases: KnownCount,
  otherMaintenance: KnownCount,
  targetMaintenance: literals(["none", "planned", "interrupted", "unknown"]),
});
const Workloads = struct({
  ...Timestamped,
  recovered: State,
  singletonsOnTarget: KnownCount,
  topology: literals(["redundant", "outage-required", "unsafe", "unknown"]),
});

export const EvidenceSchema = struct({
  disruption: Schema.optionalKey(Disruption),
  fleet: Schema.optionalKey(Fleet),
  node: Schema.optionalKey(Node),
  operations: Schema.optionalKey(Operations),
  phase: PhaseSchema,
  placement: Schema.optionalKey(Placement),
  probes: Schema.optionalKey(Probes),
  quorum: Schema.optionalKey(Quorum),
  schemaVersion: Version,
  storage: Schema.optionalKey(Storage),
  target: HostId,
  workloads: Schema.optionalKey(Workloads),
});
export type Evidence = typeof EvidenceSchema.Type;

const FindingSchema = struct({
  category: literals([
    "disruption",
    "fleet",
    "node",
    "operations",
    "placement",
    "probes",
    "quorum",
    "storage",
    "workloads",
  ]),
  code: Schema.String,
  message: Schema.String,
  remediation: Schema.String,
  severity: Severity,
});
export type Finding = typeof FindingSchema.Type;

export const ReportSchema = struct({
  evaluatedAt: Timestamp,
  findings: array(FindingSchema),
  maxAgeSeconds: Schema.Int.check(Schema.isGreaterThan(0)),
  phase: PhaseSchema,
  schemaVersion: Version,
  target: HostId,
  verdict: Verdict,
});
export type Report = typeof ReportSchema.Type;
