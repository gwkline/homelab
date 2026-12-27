import type { DeployEvidence } from "@homelab/api/overview";
import { Option, Schema } from "effect";

import { Metadata, optional, Strings, Text } from "./overview-kube.ts";

export const Workloads = Schema.Array(Schema.Struct({ metadata: Metadata }));
export const PassConfig = Schema.Struct({
  data: optional(Strings),
  metadata: Schema.Struct({ annotations: optional(Strings) }),
});
const Pass = Schema.fromJsonString(
  Schema.Struct({
    checked: Text,
    deferred: optional(Schema.Array(Text)),
    eligible: optional(Text),
    status: Schema.Literals(["done", "pending", "failed"]),
  })
);
const Outcome = Schema.fromJsonString(
  Schema.Struct({ state: Schema.Literals(["applied", "failed"]) })
);
const History = Schema.fromJsonString(
  Schema.Struct({ good: Schema.Struct({ revision: Text }) })
);
const sha = /^[0-9a-f]{7,40}$/u;
const workloadName = /^[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9.-]+$/u;

// A confirmed rollback records the restored revision in the rollout history and
// leaves the sync annotation on the revision it replaced.
const confirmedRevision = (
  annotations: Readonly<Record<string, string>> | undefined
) => {
  const history = Option.getOrNull(
    Schema.decodeUnknownOption(History)(
      annotations?.["deployer.homelab/history"]
    )
  );
  const applied = annotations?.["deployer.homelab/revision"];
  return applied !== undefined && history?.good.revision === applied
    ? applied
    : annotations?.["deployer.homelab/synced-revision"];
};

const revisionsOf = (workloads: typeof Workloads.Type) => {
  const counts = new Map<string, number>();
  for (const { metadata } of workloads) {
    const revision = confirmedRevision(metadata.annotations);
    if (revision !== undefined && sha.test(revision)) {
      counts.set(revision, (counts.get(revision) ?? 0) + 1);
    }
  }
  return [...counts]
    .map(([revision, count]) => ({ revision, workloads: count }))
    .toSorted((a, b) => b.workloads - a.workloads);
};

export const deployFrom = (
  workloads: typeof Workloads.Type | null,
  config: typeof PassConfig.Type | null
): DeployEvidence => {
  const pass = Option.getOrNull(
    Schema.decodeUnknownOption(Pass)(
      config?.metadata.annotations?.["deployer.homelab/pass"]
    )
  );
  const rollback = Option.getOrNull(
    Schema.decodeUnknownOption(Outcome)(config?.data?.outcome)
  );
  return {
    checkedAt: pass?.checked ?? null,
    deferred: pass?.deferred?.filter((name) => workloadName.test(name)) ?? null,
    deployed: workloads === null ? null : revisionsOf(workloads),
    eligible: pass?.eligible && sha.test(pass.eligible) ? pass.eligible : null,
    manualRollback: rollback?.state ?? null,
    outcome: pass?.status ?? null,
  };
};
