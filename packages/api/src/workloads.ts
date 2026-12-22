import {
  DeploymentConditionStatus,
  DeploymentConditionType,
  DeploymentStrategyType,
} from "@homelab/domain/deployment";
import { PodSummary } from "@homelab/domain/pod";
import { LabelSelector, ReplicaSetCondition } from "@homelab/domain/replicaset";
import { StatefulSetUpdateStrategy } from "@homelab/domain/statefulset";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { WatchStatus } from "./live.ts";

// Browser inventory deliberately omits pod-template images. The detail page
// has no need for them, and a cluster may use private registry paths.
export const DeploymentInventory = Schema.Struct({
  availableReplicas: Schema.optionalKey(Schema.Natural),
  conditions: Schema.Array(
    Schema.Struct({
      reason: Schema.optionalKey(Schema.String),
      status: DeploymentConditionStatus,
      type: DeploymentConditionType,
    })
  ),
  created: Schema.String,
  desiredReplicas: Schema.Natural,
  generation: Schema.Natural,
  name: Schema.String,
  namespace: Schema.String,
  observedGeneration: Schema.optionalKey(Schema.Natural),
  paused: Schema.optionalKey(Schema.Boolean),
  readyReplicas: Schema.optionalKey(Schema.Natural),
  selector: Schema.optionalKey(LabelSelector),
  strategy: DeploymentStrategyType,
  uid: Schema.optionalKey(Schema.String),
  unavailableReplicas: Schema.optionalKey(Schema.Natural),
  updatedReplicas: Schema.optionalKey(Schema.Natural),
});
export type DeploymentInventory = typeof DeploymentInventory.Type;

export const ReplicaSetInventory = Schema.Struct({
  availableReplicas: Schema.optionalKey(Schema.Finite),
  conditions: Schema.Array(ReplicaSetCondition),
  created: Schema.String,
  desiredReplicas: Schema.Finite,
  fullyLabeledReplicas: Schema.optionalKey(Schema.Finite),
  name: Schema.String,
  namespace: Schema.String,
  owner: Schema.NullOr(Schema.String),
  ownerKind: Schema.optionalKey(Schema.NullOr(Schema.String)),
  ownerUid: Schema.optionalKey(Schema.NullOr(Schema.String)),
  readyReplicas: Schema.optionalKey(Schema.Finite),
  selector: LabelSelector,
  uid: Schema.optionalKey(Schema.String),
});
export type ReplicaSetInventory = typeof ReplicaSetInventory.Type;

export const StatefulSetInventory = Schema.Struct({
  created: Schema.String,
  desiredReplicas: Schema.Natural,
  name: Schema.String,
  namespace: Schema.String,
  readyReplicas: Schema.Natural,
  runsT3Code: Schema.optionalKey(Schema.Boolean),
  uid: Schema.optionalKey(Schema.String),
  updateStrategy: Schema.optionalKey(StatefulSetUpdateStrategy),
});
export type StatefulSetInventory = typeof StatefulSetInventory.Type;

export const WorkloadsWatch = Schema.Struct({
  deploymentStatus: WatchStatus,
  deployments: Schema.Array(DeploymentInventory),
  lastUpdatedAt: Schema.NullOr(Schema.String),
  pods: Schema.Array(PodSummary),
  podsStatus: WatchStatus,
  replicaSets: Schema.Array(ReplicaSetInventory),
  replicaSetsStatus: WatchStatus,
  since: Schema.NullOr(Schema.String),
  statefulSets: Schema.optionalKey(Schema.Array(StatefulSetInventory)),
  statefulSetsStatus: Schema.optionalKey(WatchStatus),
  status: WatchStatus,
});
export type WorkloadsWatch = typeof WorkloadsWatch.Type;

export const WorkloadsRpcs = RpcGroup.make(
  Rpc.make("WatchWorkloads", { stream: true, success: WorkloadsWatch })
);
