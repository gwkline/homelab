import type { Machine } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import {
  parseCpuQuantity,
  parseMemoryQuantity,
} from "@homelab/domain/quantity";
// The boundary between raw Kubernetes JSON and Console's domain. This
// file is the one place in the package allowed to touch JSON.parse and
// sync schema decodes; everything downstream receives typed values or
// typed failures.
import { Effect, Option, Schema, Predicate } from "effect";

import type { KubernetesError } from "./errors.ts";
import { kubernetesError } from "./errors.ts";
import { ResourceVersion, usableVersion } from "./resource-version.ts";

// A node as the API sends it, reduced to what Console reads. Everything
// the API sometimes omits is optional and defaulted after the decode, so a
// node with a stripped status still renders.
const NodeJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    name: Schema.String,
  }),
  spec: Schema.Struct({
    unschedulable: Schema.optional(Schema.Boolean),
  }),
  status: Schema.Struct({
    addresses: Schema.optional(
      Schema.Array(
        Schema.Struct({ address: Schema.String, type: Schema.String })
      )
    ),
    capacity: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    conditions: Schema.optional(
      Schema.Array(
        Schema.Struct({
          lastTransitionTime: Schema.optional(Schema.NullOr(Schema.String)),
          reason: Schema.optional(Schema.NullOr(Schema.String)),
          status: Schema.Literals(["True", "False", "Unknown"]),
          type: Schema.String,
        })
      )
    ),
    nodeInfo: Schema.optional(
      Schema.Struct({
        architecture: Schema.optional(Schema.String),
        kernelVersion: Schema.optional(Schema.String),
        kubeletVersion: Schema.optional(Schema.String),
        osImage: Schema.optional(Schema.String),
      })
    ),
  }),
});

const PodJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    name: Schema.String,
    namespace: Schema.String,
  }),
  spec: Schema.Struct({
    containers: Schema.Array(Schema.Struct({ name: Schema.String })),
    nodeName: Schema.optional(Schema.String),
  }),
  status: Schema.Struct({
    containerStatuses: Schema.optional(
      Schema.Array(
        Schema.Struct({
          ready: Schema.optional(Schema.Boolean),
          restartCount: Schema.optional(Schema.Finite),
          state: Schema.optional(
            Schema.Struct({
              waiting: Schema.optional(
                Schema.Struct({ reason: Schema.optional(Schema.String) })
              ),
            })
          ),
        })
      )
    ),
    phase: Schema.optional(
      Schema.Literals(["Pending", "Running", "Succeeded", "Failed", "Unknown"])
    ),
  }),
});

// The list answer: the resourceVersion a watch resumes from, and the raw
// items to decode and fold. Without a usable one the list has failed.
export const ListJson = Schema.Struct({
  items: Schema.Array(Schema.Unknown),
  metadata: Schema.Struct({ resourceVersion: ResourceVersion }),
});

// One NDJSON line off a watch stream: a live event, a bookmark (one of
// which ends the initial events), or the ERROR envelope the API sends
// (resourceVersion expired) before closing.
export const WatchLineJson = Schema.Union([
  Schema.Struct({
    object: Schema.Unknown,
    type: Schema.Literals(["ADDED", "MODIFIED", "DELETED"]),
  }),
  Schema.Struct({
    object: Schema.Struct({
      metadata: Schema.Struct({
        annotations: Schema.optional(
          Schema.Record(Schema.String, Schema.String)
        ),
        resourceVersion: Schema.optional(Schema.String),
      }),
    }),
    type: Schema.Literals(["BOOKMARK"]),
  }),
  Schema.Struct({
    object: Schema.Struct({
      code: Schema.optional(Schema.Finite),
      message: Schema.optional(Schema.String),
    }),
    type: Schema.Literals(["ERROR"]),
  }),
]);
export type WatchLine = typeof WatchLineJson.Type;

// What identifies a watched object, whatever its kind. Each field is read on
// its own: one bad field must not hide what the others say.
const RefJson = Schema.Struct({
  metadata: Schema.Record(Schema.String, Schema.Unknown),
});
export interface ObjectRef {
  readonly name?: string | undefined;
  readonly namespace?: string | undefined;
  readonly uid?: string | undefined;
}

const refOption = Schema.decodeUnknownOption(RefJson);

const textOf = (value: unknown): string | undefined =>
  Predicate.isString(value) ? value : undefined;

export const objectRef = (object: unknown): ObjectRef =>
  Option.match(refOption(object), {
    onNone: () => ({}),
    onSome: ({ metadata }) => ({
      name: textOf(metadata["name"]),
      namespace: textOf(metadata["namespace"]),
      uid: textOf(metadata["uid"]),
    }),
  });

export const versionOf = (object: unknown) =>
  Option.match(refOption(object), {
    onNone: (): ResourceVersion | undefined => undefined,
    onSome: ({ metadata }) => usableVersion(metadata["resourceVersion"]),
  });

const NODE_ROLE = /^node-role\.kubernetes\.io\/(?<role>\S+)$/u;

const nodeRoles = (
  labels: Readonly<Record<string, string>>
): readonly string[] => {
  const roles: string[] = [];
  for (const key of Object.keys(labels)) {
    const role = NODE_ROLE.exec(key)?.groups?.role;
    if (role !== undefined) {
      roles.push(role);
    }
  }
  return roles;
};

const nodeInternalIp = (
  addresses: readonly { readonly type: string; readonly address: string }[]
): string | null => {
  const found = addresses.find((entry) => entry.type === "InternalIP");
  return found?.address ?? null;
};

const isReady = (
  conditions: readonly {
    readonly type: string;
    readonly status: "True" | "False" | "Unknown";
  }[]
): boolean =>
  conditions.some(
    (condition) => condition.type === "Ready" && condition.status === "True"
  );

// The pure projection from decoded node JSON to Console's machine. Every
// default is a value the UI can show without special cases.
export const machineFromNodeJson = (json: typeof NodeJson.Type): Machine => {
  const capacity = json.status.capacity ?? {};
  const { nodeInfo } = json.status;
  return {
    arch: nodeInfo?.architecture ?? "unknown",
    conditions: (json.status.conditions ?? []).map((condition) => ({
      lastTransitionTime: condition.lastTransitionTime ?? null,
      ...(condition.reason === undefined ? {} : { reason: condition.reason }),
      status: condition.status,
      type: condition.type,
    })),
    cordoned: json.spec.unschedulable === true,
    cpuCores: parseCpuQuantity(capacity.cpu ?? "0"),
    created: json.metadata.creationTimestamp,
    internalIp: nodeInternalIp(json.status.addresses ?? []),
    kernelVersion: nodeInfo?.kernelVersion ?? "unknown",
    kubeletVersion: nodeInfo?.kubeletVersion ?? "unknown",
    memoryBytes: parseMemoryQuantity(capacity.memory ?? "0"),
    name: json.metadata.name,
    os: nodeInfo?.osImage ?? "unknown",
    podCapacity: parseCpuQuantity(capacity.pods ?? "0"),
    ready: isReady(json.status.conditions ?? []),
    roles: nodeRoles(json.metadata.labels ?? {}),
  };
};

// A pod's headline: its waiting container's reason when one is stuck
// (CrashLoopBackOff, ImagePullBackOff), because the phase alone stays
// "Running" while the container restarts in place.
export const podFromPodJson = (json: typeof PodJson.Type): PodSummary => ({
  created: json.metadata.creationTimestamp,
  name: json.metadata.name,
  namespace: json.metadata.namespace,
  nodeName: json.spec.nodeName ?? null,
  phase: json.status.phase ?? "Unknown",
  readyContainers:
    json.status.containerStatuses === undefined
      ? null
      : json.status.containerStatuses.filter(
          (container) => container.ready === true
        ).length,
  restarts: (json.status.containerStatuses ?? []).reduce(
    (total, container) => total + (container.restartCount ?? 0),
    0
  ),
  totalContainers: json.spec.containers.length,
  waitingReason:
    (json.status.containerStatuses ?? []).find(
      (container) => container.state?.waiting !== undefined
    )?.state?.waiting?.reason ?? null,
});

export const decodeNodeJson = (
  json: unknown
): Effect.Effect<typeof NodeJson.Type, KubernetesError> =>
  Schema.decodeUnknownEffect(NodeJson)(json).pipe(
    Effect.mapError(() =>
      kubernetesError("decode", "a node object did not match the API contract")
    )
  );

export const decodePodJson = (
  json: unknown
): Effect.Effect<typeof PodJson.Type, KubernetesError> =>
  Schema.decodeUnknownEffect(PodJson)(json).pipe(
    Effect.mapError(() =>
      kubernetesError("decode", "a pod object did not match the API contract")
    )
  );

export const decodeListJson = (
  json: unknown
): Effect.Effect<typeof ListJson.Type, KubernetesError> =>
  Schema.decodeUnknownEffect(ListJson)(json).pipe(
    Effect.mapError(() =>
      kubernetesError(
        "decode",
        "the list answer did not match the API contract"
      )
    )
  );

export const decodeWatchLine = (
  line: string
): Effect.Effect<WatchLine, KubernetesError> =>
  Schema.decodeEffect(Schema.fromJsonString(WatchLineJson))(line).pipe(
    Effect.mapError(() =>
      kubernetesError("decode", "a watch line did not match the API contract")
    )
  );
