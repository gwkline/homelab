import { Schema } from "effect";

// A pod as Console lists it: enough to place it on a machine, show its
// phase and restarts, and say why a container is stuck when one is. The
// phase is the API's own literal set; waitingReason is the first waiting
// container's reason (CrashLoopBackOff and friends), because the phase
// alone stays "Running" while a container restarts in place.
export const PodPhase = Schema.Literals([
  "Pending",
  "Running",
  "Succeeded",
  "Failed",
  "Unknown",
]);
export type PodPhase = typeof PodPhase.Type;

export const PodSummary = Schema.Struct({
  created: Schema.String,
  name: Schema.String,
  namespace: Schema.String,
  nodeName: Schema.NullOr(Schema.String),
  owners: Schema.optional(
    Schema.Array(
      Schema.Struct({
        controller: Schema.Boolean,
        kind: Schema.String,
        name: Schema.String,
        uid: Schema.NullOr(Schema.String),
      })
    )
  ),
  phase: PodPhase,
  readyContainers: Schema.NullOr(Schema.Finite),
  restarts: Schema.NullOr(Schema.Finite),
  totalContainers: Schema.Finite,
  uid: Schema.optional(Schema.NullOr(Schema.String)),
  waitingReason: Schema.NullOr(Schema.String),
});
export type PodSummary = typeof PodSummary.Type;

// The set the machines detail page shows: every pod the scheduler placed
// on one machine.
export const PodsOnMachine = Schema.Struct({
  machine: Schema.String,
  pods: Schema.Array(PodSummary),
});
export type PodsOnMachine = typeof PodsOnMachine.Type;

// The scheduler assigns exactly one QoS class from the containers' requests
// and limits; the strings are the API's, so the detail page can branch on
// them instead of re-deriving the class from resources.
export const PodQosClass = Schema.Literals([
  "BestEffort",
  "Burstable",
  "Guaranteed",
]);
export type PodQosClass = typeof PodQosClass.Type;

// An amount a container declares for CPU or memory. A container that sets
// no request or limit has no amount; null keeps that distinct from a
// declared zero.
const ResourceAmounts = Schema.Struct({
  cpuCores: Schema.NullOr(Schema.Finite),
  memoryBytes: Schema.NullOr(Schema.Finite),
});
export type PodResourceAmounts = typeof ResourceAmounts.Type;

export const PodContainerResources = Schema.Struct({
  limits: ResourceAmounts,
  requests: ResourceAmounts,
});
export type PodContainerResources = typeof PodContainerResources.Type;

// A container is in exactly one of the three states the kubelet reports.
// A waiting or terminated reason is an open string (CrashLoopBackOff,
// OOMKilled, ...) and is carried as the API sends it; the state itself is
// the closed set the UI branches on.
export const PodContainerState = Schema.TaggedUnion({
  Running: { startedAt: Schema.String },
  Terminated: {
    exitCode: Schema.Finite,
    finishedAt: Schema.NullOr(Schema.String),
    reason: Schema.NullOr(Schema.String),
    startedAt: Schema.NullOr(Schema.String),
  },
  Waiting: {
    reason: Schema.NullOr(Schema.String),
  },
});
export type PodContainerState = typeof PodContainerState.Type;

export const PodTermination = Schema.Struct({
  exitCode: Schema.Finite,
  finishedAt: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
});
export type PodTermination = typeof PodTermination.Type;

// One container of a pod. name and image are free-form API values, while
// ready, restarts and state come from the matching containerStatus. A pod
// the scheduler has not started has no containerStatus yet, so state stays
// null rather than inventing a waiting state the API never reported.
export const PodContainer = Schema.Struct({
  image: Schema.String,
  name: Schema.String,
  previousTermination: Schema.NullOr(PodTermination),
  ready: Schema.NullOr(Schema.Boolean),
  resources: PodContainerResources,
  restarts: Schema.NullOr(Schema.Finite),
  state: Schema.NullOr(PodContainerState),
});
export type PodContainer = typeof PodContainer.Type;

// An ownerReference as the detail page follows it. kind is deliberately
// open: the console tracks ReplicaSet, StatefulSet, DaemonSet and Job today,
// but a custom resource can own a pod, so a closed set would reject the API.
export const PodOwner = Schema.Struct({
  controller: Schema.Boolean,
  kind: Schema.String,
  name: Schema.String,
  uid: Schema.NullOr(Schema.String),
});
export type PodOwner = typeof PodOwner.Type;

export const PodCondition = Schema.Struct({
  lastTransitionTime: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  status: Schema.Literals(["True", "False", "Unknown"]),
  type: Schema.String,
});
export type PodCondition = typeof PodCondition.Type;

// The aggregate the pod detail page works from. owners keeps the API's
// reference order so a caller can walk the chain; PodSummary stays the
// lighter row the lists and the machines page use.
export const Pod = Schema.Struct({
  conditions: Schema.Array(PodCondition),
  containers: Schema.Array(PodContainer),
  // ISO 8601, as the API returns it.
  created: Schema.String,
  initContainers: Schema.Array(PodContainer),
  labels: Schema.Record(Schema.String, Schema.String),
  name: Schema.String,
  namespace: Schema.String,
  nodeName: Schema.NullOr(Schema.String),
  owners: Schema.Array(PodOwner),
  phase: Schema.NullOr(PodPhase),
  // A pod whose status the API has not populated yet carries no class, so
  // null keeps that absence visible instead of choosing one.
  qosClass: Schema.NullOr(PodQosClass),
  uid: Schema.NullOr(Schema.String),
});
export type Pod = typeof Pod.Type;

// Collection RPCs deliberately derive this compact contract from the
// retained detail projection instead of serializing structural extensions.
export const podSummaryOf = (pod: Pod): PodSummary => {
  const waiting = pod.containers.find(
    (container) => container.state?._tag === "Waiting"
  )?.state;
  return {
    created: pod.created,
    name: pod.name,
    namespace: pod.namespace,
    nodeName: pod.nodeName,
    owners: pod.owners,
    phase: pod.phase ?? "Unknown",
    readyContainers:
      pod.containers.length === 0 ||
      pod.containers.every((container) => container.ready === null)
        ? null
        : pod.containers.filter((container) => container.ready === true).length,
    restarts:
      pod.containers.length === 0 ||
      pod.containers.some((container) => container.restarts === null)
        ? null
        : pod.containers.reduce(
            (sum, container) => sum + (container.restarts ?? 0),
            0
          ),
    totalContainers: pod.containers.length,
    uid: pod.uid,
    waitingReason: waiting?._tag === "Waiting" ? waiting.reason : null,
  };
};
