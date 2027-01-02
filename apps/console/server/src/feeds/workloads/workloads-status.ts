import type { WorkloadsWatch } from "@homelab/api/workloads";
import type { Deployment } from "@homelab/domain/deployment";
import type { Pod } from "@homelab/domain/pod";
import type { ReplicaSet } from "@homelab/domain/replicaset";
import type { StatefulSet } from "@homelab/domain/statefulset";

export type Source = "deployments" | "replicaSets" | "pods" | "statefulSets";
export type Status = WorkloadsWatch["status"];
export interface State {
  readonly deployments: ReadonlyMap<string, Deployment>;
  readonly replicaSets: ReadonlyMap<string, ReplicaSet>;
  readonly pods: ReadonlyMap<string, Pod>;
  readonly statefulSets: ReadonlyMap<string, StatefulSet>;
  readonly statuses: Readonly<Record<Source, Status>>;
  readonly lastUpdatedAt: string | null;
  readonly since: string | null;
}
// StatefulSets count only while their rows are shown, so a feed that has none
// to show does not pause the rest.
export const combined = (
  statuses: Readonly<Record<Source, Status>>,
  statefulSets: ReadonlyMap<string, StatefulSet>
): Status => {
  const values = new Set([
    statuses.deployments,
    statuses.replicaSets,
    statuses.pods,
    ...(statefulSets.size > 0 ? [statuses.statefulSets] : []),
  ]);
  if (values.has("permission-denied")) {
    return "permission-denied";
  }
  if (values.has("reconnecting")) {
    return "reconnecting";
  }
  return values.has("unconfirmed") ? "unconfirmed" : "live";
};
export const initial: State = {
  deployments: new Map(),
  lastUpdatedAt: null,
  pods: new Map(),
  replicaSets: new Map(),
  since: null,
  statefulSets: new Map(),
  statuses: {
    deployments: "reconnecting",
    pods: "reconnecting",
    replicaSets: "reconnecting",
    statefulSets: "reconnecting",
  },
};
