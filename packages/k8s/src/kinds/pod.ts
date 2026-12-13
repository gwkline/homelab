import type {
  PodContainer,
  PodContainerResources,
  PodContainerState,
  PodOwner,
  PodCondition,
  PodTermination,
} from "@homelab/domain/pod";
import { Pod, PodPhase, PodQosClass } from "@homelab/domain/pod";
import {
  parseCpuQuantity,
  parseMemoryQuantity,
} from "@homelab/domain/quantity";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// The Pod kind: the API object reduced to the domain projection the pod
// detail page works from. The list page keeps its lighter PodSummary through
// the older decode.ts path; this file is the full aggregate.

const ResourceListJson = Schema.Record(Schema.String, Schema.String);

const ContainerJson = Schema.Struct({
  image: Schema.String,
  name: Schema.String,
  // A container that declares nothing has no resources object at all; an
  // empty object is distinct from an absent one only to the API, so both
  // reduce to null amounts below.
  resources: Schema.optional(
    Schema.Struct({
      limits: Schema.optional(ResourceListJson),
      requests: Schema.optional(ResourceListJson),
    })
  ),
});

const ContainerStateJson = Schema.Struct({
  running: Schema.optional(Schema.Struct({ startedAt: Schema.String })),
  terminated: Schema.optional(
    Schema.Struct({
      exitCode: Schema.Finite,
      finishedAt: Schema.optional(Schema.String),
      reason: Schema.optional(Schema.String),
      startedAt: Schema.optional(Schema.String),
    })
  ),
  waiting: Schema.optional(
    Schema.Struct({ reason: Schema.optional(Schema.String) })
  ),
});

const ContainerStatusJson = Schema.Struct({
  lastState: Schema.optional(ContainerStateJson),
  name: Schema.String,
  ready: Schema.Boolean,
  restartCount: Schema.Finite,
  state: Schema.optional(ContainerStateJson),
});
const ConditionJson = Schema.Struct({
  lastTransitionTime: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  status: Schema.Literals(["True", "False", "Unknown"]),
  type: Schema.String,
});
const safeLabelKeys = [
  "app.kubernetes.io/name",
  "app.kubernetes.io/component",
  "app.kubernetes.io/part-of",
  "app.kubernetes.io/instance",
] as const;

// The API object this kind reads. Every field Console shows is optional
// exactly where the API may omit it: a pending pod has no nodeName and no
// containerStatuses, and a pod whose status has not been populated has no
// phase, so those absences stay absent rather than being invented here.
const PodJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    name: Schema.String,
    namespace: Schema.String,
    ownerReferences: Schema.optional(
      Schema.Array(
        Schema.Struct({
          controller: Schema.optional(Schema.Boolean),
          // A custom resource can own a pod, so the kind is deliberately the
          // API's open string rather than a closed set this decoder guesses.
          kind: Schema.String,
          name: Schema.String,
          uid: Schema.optional(Schema.String),
        })
      )
    ),
    uid: Schema.optional(Schema.String),
  }),
  spec: Schema.Struct({
    containers: Schema.Array(ContainerJson),
    initContainers: Schema.optional(Schema.Array(ContainerJson)),
    nodeName: Schema.optional(Schema.String),
  }),
  status: Schema.optional(
    Schema.Struct({
      conditions: Schema.optional(Schema.Array(ConditionJson)),
      containerStatuses: Schema.optional(Schema.Array(ContainerStatusJson)),
      initContainerStatuses: Schema.optional(Schema.Array(ContainerStatusJson)),
      phase: Schema.optional(PodPhase),
      qosClass: Schema.optional(PodQosClass),
    })
  ),
});

type ApiPod = typeof PodJson.Type;
type ApiContainer = typeof ContainerJson.Type;
type ApiContainerStatus = typeof ContainerStatusJson.Type;
type ApiContainerState = typeof ContainerStateJson.Type;

const amountOf = (
  resources: Readonly<Record<string, string>> | undefined,
  key: "cpu" | "memory"
): number | null => {
  const raw = resources?.[key];
  if (raw === undefined) {
    return null;
  }
  // A malformed quantity becomes NaN, and the final Pod decode rejects it:
  // an impossible amount is an issue, never a zero the page would draw.
  return key === "cpu" ? parseCpuQuantity(raw) : parseMemoryQuantity(raw);
};

const resourcesOf = (container: ApiContainer): PodContainerResources => ({
  limits: {
    cpuCores: amountOf(container.resources?.limits, "cpu"),
    memoryBytes: amountOf(container.resources?.limits, "memory"),
  },
  requests: {
    cpuCores: amountOf(container.resources?.requests, "cpu"),
    memoryBytes: amountOf(container.resources?.requests, "memory"),
  },
});

// The kubelet reports at most one state; an empty state object means it has
// not reported one yet, which is a real absence for a not-yet-started pod.
const stateOf = (
  state: ApiContainerState | undefined
): PodContainerState | null => {
  if (state?.running !== undefined) {
    return { _tag: "Running", startedAt: state.running.startedAt };
  }
  if (state?.terminated !== undefined) {
    const { terminated } = state;
    return {
      _tag: "Terminated",
      exitCode: terminated.exitCode,
      finishedAt: terminated.finishedAt ?? null,
      reason: terminated.reason ?? null,
      startedAt: terminated.startedAt ?? null,
    };
  }
  if (state?.waiting !== undefined) {
    return {
      _tag: "Waiting",
      reason: state.waiting.reason ?? null,
    };
  }
  return null;
};

const previousTerminationOf = (
  state: ApiContainerState | undefined
): PodTermination | null => {
  const terminated = state?.terminated;
  return terminated === undefined
    ? null
    : {
        exitCode: terminated.exitCode,
        finishedAt: terminated.finishedAt ?? null,
        reason: terminated.reason ?? null,
        startedAt: terminated.startedAt ?? null,
      };
};

const statusNamed = (
  statuses: readonly ApiContainerStatus[],
  name: string
): ApiContainerStatus | undefined =>
  statuses.find((status) => status.name === name);

// Containers come from the spec, statuses are joined by name: the spec is
// what the user declared, and a status without a spec container is not
// something the detail page can render a row for.
const containerOf = (
  container: ApiContainer,
  statuses: readonly ApiContainerStatus[]
): PodContainer => {
  const status = statusNamed(statuses, container.name);
  return {
    image: container.image,
    name: container.name,
    previousTermination: previousTerminationOf(status?.lastState),
    ready: status?.ready ?? null,
    resources: resourcesOf(container),
    restarts: status?.restartCount ?? null,
    state: stateOf(status?.state),
  };
};

const ownersOf = (pod: ApiPod): readonly PodOwner[] =>
  (pod.metadata.ownerReferences ?? []).map((owner) => ({
    // An ownerReference without the controller flag is still an owner, but
    // not the controlling one; false is what the API's absence means.
    controller: owner.controller === true,
    kind: owner.kind,
    name: owner.name,
    uid: owner.uid ?? null,
  }));

// The pure projection from the decoded API object to the domain aggregate.
export const podFromPodJson = (json: ApiPod): Pod => ({
  conditions: (json.status?.conditions ?? []).map(
    (condition): PodCondition => ({
      lastTransitionTime: condition.lastTransitionTime ?? null,
      reason: condition.reason ?? null,
      status: condition.status,
      type: condition.type,
    })
  ),
  containers: json.spec.containers.map((container) =>
    containerOf(container, json.status?.containerStatuses ?? [])
  ),
  created: json.metadata.creationTimestamp,
  initContainers: (json.spec.initContainers ?? []).map((container) =>
    containerOf(container, json.status?.initContainerStatuses ?? [])
  ),
  labels: Object.fromEntries(
    safeLabelKeys.flatMap((key) => {
      const value = json.metadata.labels?.[key];
      return value === undefined ? [] : [[key, value]];
    })
  ),
  name: json.metadata.name,
  namespace: json.metadata.namespace,
  nodeName: json.spec.nodeName ?? null,
  owners: ownersOf(json),
  phase: json.status?.phase ?? null,
  qosClass: json.status?.qosClass ?? null,
  uid: json.metadata.uid ?? null,
});

// The boundary decode: the API contract first, then the domain aggregate.
// The second decode is what turns an impossible reading (NaN quantity) into
// a typed failure instead of a number the UI would have to distrust.
export const decodePod = (json: unknown): Effect.Effect<Pod, KubernetesError> =>
  Effect.flatMap(
    Schema.decodeUnknownEffect(PodJson)(json).pipe(
      Effect.mapError(() =>
        kubernetesError("decode", "a pod object did not match the API contract")
      )
    ),
    (api) =>
      Schema.decodeEffect(Pod)(podFromPodJson(api)).pipe(
        Effect.mapError(() =>
          kubernetesError(
            "decode",
            "a pod object carried a reading the domain cannot represent"
          )
        )
      )
  );

export const podSpec: KindSpec<Pod> = {
  decode: decodePod,
  name: "pods",
  path: "/api/v1/pods",
};

registerKind(podSpec);
