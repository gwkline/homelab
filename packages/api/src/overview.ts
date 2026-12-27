import { Schema } from "effect";

import { ReachabilityEvidence } from "./reachability.ts";

export const overviewEvidencePath = "/api/overview/evidence";

export const DatasetName = Schema.Literals([
  "NAS",
  "Photos",
  "Postgres",
  "Work T3",
  "Executor",
]);
export type DatasetName = typeof DatasetName.Type;

// One scheduled backup or restore check. "disabled" is a suspended schedule
// that has never completed; "template" is suspended but has been run by hand.
export const ProtectionEvidence = Schema.Struct({
  lastSuccessAt: Schema.NullOr(Schema.String),
  state: Schema.Literals([
    "current",
    "overdue",
    "failed",
    "never",
    "disabled",
    "template",
    "not-configured",
    "unavailable",
  ]),
});
export type ProtectionEvidence = typeof ProtectionEvidence.Type;

export const Dataset = Schema.Struct({
  backup: ProtectionEvidence,
  name: DatasetName,
  // "dump-read" reads a dump without restoring a database, so it is not a
  // verified restore.
  restore: ProtectionEvidence,
  restoreKind: Schema.Literals(["restore", "dump-read", "none"]),
  scope: Schema.String,
});
export type Dataset = typeof Dataset.Type;

export const EvictionCause = Schema.Literals([
  "local-storage-limit",
  "node-disk-pressure",
  "node-memory-pressure",
  "other",
]);
export type EvictionCause = typeof EvictionCause.Type;

export const WorkCapacity = Schema.Struct({
  buildStartBytes: Schema.NullOr(Schema.Finite),
  buildStopBytes: Schema.NullOr(Schema.Finite),
  ephemeralLimitBytes: Schema.NullOr(Schema.Finite),
  ephemeralUsedBytes: Schema.NullOr(Schema.Finite),
  eviction: Schema.NullOr(
    Schema.Struct({
      at: Schema.NullOr(Schema.String),
      cause: EvictionCause,
    })
  ),
  // False when pods or events could not be read, so no eviction is not a fact.
  evictionChecked: Schema.Boolean,
  sharedAvailableBytes: Schema.NullOr(Schema.Finite),
  sharedObservedAt: Schema.NullOr(Schema.String),
});
export type WorkCapacity = typeof WorkCapacity.Type;

export const DeployEvidence = Schema.Struct({
  checkedAt: Schema.NullOr(Schema.String),
  deferred: Schema.NullOr(Schema.Array(Schema.String)),
  deployed: Schema.NullOr(
    Schema.Array(
      Schema.Struct({ revision: Schema.String, workloads: Schema.Natural })
    )
  ),
  eligible: Schema.NullOr(Schema.String),
  manualRollback: Schema.NullOr(Schema.Literals(["applied", "failed"])),
  outcome: Schema.NullOr(Schema.Literals(["done", "pending", "failed"])),
});
export type DeployEvidence = typeof DeployEvidence.Type;

const Named = Schema.Struct({ name: Schema.String, namespace: Schema.String });

// Ingress to backend placement, for folding routes into a machine's incident.
export const Exposure = Schema.Struct({
  ingresses: Schema.Array(
    Schema.Struct({
      ingress: Named,
      proxyGroup: Schema.optionalKey(Schema.String),
      routes: Schema.Array(Schema.Struct({ service: Schema.String })),
    })
  ),
  services: Schema.Array(
    Schema.Struct({
      pods: Schema.Array(
        Schema.Struct({ nodeName: Schema.NullOr(Schema.String) })
      ),
      service: Named,
    })
  ),
});
export type Exposure = typeof Exposure.Type;

export const OverviewEvidence = Schema.Struct({
  datasets: Schema.Array(Dataset),
  deploy: DeployEvidence,
  exposure: Schema.NullOr(Exposure),
  generatedAt: Schema.String,
  routes: Schema.Array(ReachabilityEvidence),
  work: WorkCapacity,
});
export type OverviewEvidence = typeof OverviewEvidence.Type;
