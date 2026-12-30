import { PersonalCoverage } from "@homelab/domain/personal-coverage";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

const Time = Schema.NullOr(Schema.String);
const Text = Schema.NullOr(Schema.String);
const Bytes = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const Availability = Schema.Literals([
  "available",
  "partial",
  "denied",
  "unavailable",
]);

const OverviewEvidenceSourceStatus = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  observedAt: Time,
  status: Schema.Literals(["live", "stale", "denied", "unavailable"]),
});
export type OverviewEvidenceSourceStatus =
  typeof OverviewEvidenceSourceStatus.Type;

const OverviewNodeCondition = Schema.Struct({
  lastSeenAt: Time,
  node: Schema.String,
  ready: Schema.Boolean,
  reason: Text,
});

const OverviewRouteEvidence = Schema.Struct({
  backendNode: Text,
  evidence: Schema.Literals(["placement", "affinity", "proxy-node", "none"]),
  id: Schema.String,
  lastSeenAt: Time,
  name: Schema.String,
  proxyNode: Text,
  reachable: Schema.Boolean,
  serviceId: Schema.String,
  strandedProxy: Schema.Boolean,
});
export type OverviewRouteEvidence = typeof OverviewRouteEvidence.Type;

const OverviewPlacementRisk = Schema.Struct({
  distinctNodes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  name: Schema.String,
  namespace: Schema.String,
  node: Text,
  replicas: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  serviceId: Schema.String,
});

const OverviewConnectivity = Schema.Struct({
  nodeConditions: Schema.Array(OverviewNodeCondition),
  placementRisks: Schema.Array(OverviewPlacementRisk),
  routes: Schema.Array(OverviewRouteEvidence),
});
export type OverviewConnectivity = typeof OverviewConnectivity.Type;

const WorkT3Capacity = Schema.Struct({
  buildStartFloorBytes: Bytes,
  colocatedPvcClaims: Schema.Array(Schema.String),
  ephemeralLimitBytes: Schema.NullOr(Bytes),
  ephemeralUsedBytes: Schema.NullOr(Bytes),
  lastEvictionCause: Text,
  observedAt: Time,
  serverThresholdBytes: Bytes,
  sharedSsdAvailableBytes: Schema.NullOr(Bytes),
  state: Availability,
});
export type WorkT3Capacity = typeof WorkT3Capacity.Type;

const MissingProtection = [
  "overdue",
  "failed",
  "never",
  "unavailable",
  "suspended-template",
  "disabled",
] as const;

const OverviewDataset = Schema.Struct({
  backup: Schema.Struct({
    lastCompletedAt: Time,
    note: Text,
    state: Schema.Literals(["ok", ...MissingProtection]),
  }),
  cadenceHours: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0))),
  id: Schema.Literals(["nas", "photos", "postgres", "work-t3", "executor"]),
  label: Schema.String,
  restore: Schema.Struct({
    lastVerifiedAt: Time,
    note: Text,
    state: Schema.Literals(["verified", ...MissingProtection]),
  }),
  scope: Schema.String,
});
export type OverviewDataset = typeof OverviewDataset.Type;

const OverviewDeployEvidence = Schema.Struct({
  deferredWorkloads: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      namespace: Schema.String,
      reason: Schema.String,
    })
  ),
  deployedRevision: Text,
  detailsHref: Schema.NullOr(
    Schema.String.check(Schema.isPattern(/^\/(?!\/)[a-zA-Z0-9/?=&._%-]*$/u))
  ),
  lastPassAt: Time,
  lastPassOutcome: Schema.Literals([
    "succeeded",
    "failed",
    "partial",
    "unknown",
  ]),
  latestGreenMainRevision: Text,
  manualChanges: Schema.Array(
    Schema.Struct({
      detectedAt: Schema.String,
      resource: Schema.String,
      summary: Schema.String,
    })
  ),
  nextStep: Text,
  observedAt: Time,
  state: Availability,
});
export type OverviewDeployEvidence = typeof OverviewDeployEvidence.Type;

export const OverviewEvidence = Schema.Struct({
  connectivity: OverviewConnectivity,
  coverage: Schema.optionalKey(PersonalCoverage),
  datasets: Schema.Array(OverviewDataset),
  deploy: OverviewDeployEvidence,
  provenance: Schema.Struct({
    generatedAt: Schema.String,
    sources: Schema.Array(OverviewEvidenceSourceStatus),
  }),
  workT3Capacity: WorkT3Capacity,
});
export type OverviewEvidence = typeof OverviewEvidence.Type;

export const OverviewEvidenceRpcs = RpcGroup.make(
  Rpc.make("GetOverviewEvidence", { success: OverviewEvidence })
);
