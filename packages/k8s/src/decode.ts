import type { Machine } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import {
  parseCpuQuantity,
  parseMemoryQuantity,
} from "@homelab/domain/quantity";
import { Schema } from "effect";

// The k8s Node JSON, reduced to exactly what the panel reads. Every field
// the API sometimes omits is optional here and defaulted after the decode,
// so a node with a stripped status still renders.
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
        Schema.Struct({ status: Schema.String, type: Schema.String })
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
    nodeName: Schema.optional(Schema.String),
  }),
  status: Schema.Struct({
    containerStatuses: Schema.optional(
      Schema.Array(
        Schema.Struct({ restartCount: Schema.optional(Schema.Number) })
      )
    ),
    phase: Schema.optional(Schema.String),
  }),
});

const NODE_ROLE = /^node\.role\.kubernetes\.io\/(?<role>\S+)$/u;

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
  addresses: readonly {
    readonly type: string;
    readonly address: string;
  }[]
): string | null => {
  const found = addresses.find((entry) => entry.type === "InternalIP");
  return found?.address ?? null;
};

const isReady = (
  conditions: readonly {
    readonly type: string;
    readonly status: string;
  }[]
): boolean =>
  conditions.some(
    (condition) => condition.type === "Ready" && condition.status === "True"
  );

// The pure projection from decoded node JSON to the panel's machine. Every
// default is a value the UI can show without special cases.
export const machineFromNodeJson = (json: typeof NodeJson.Type): Machine => {
  const capacity = json.status.capacity ?? {};
  const { nodeInfo } = json.status;
  return {
    arch: nodeInfo?.architecture ?? "unknown",
    conditions: (json.status.conditions ?? []).map((condition) => ({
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

export const podFromPodJson = (json: typeof PodJson.Type): PodSummary => ({
  created: json.metadata.creationTimestamp,
  name: json.metadata.name,
  namespace: json.metadata.namespace,
  nodeName: json.spec.nodeName ?? null,
  phase: json.status.phase ?? "Unknown",
  restarts: (json.status.containerStatuses ?? []).reduce(
    (total, container) => total + (container.restartCount ?? 0),
    0
  ),
});

// The watch envelope: one NDJSON line off the watch stream.
export const WatchEventJson = Schema.Struct({
  object: Schema.Unknown,
  type: Schema.String,
});
export const decodeWatchEventJson = Schema.decodeUnknownSync(WatchEventJson);

export const decodeNodeJson = Schema.decodeUnknownSync(NodeJson);
export const decodePodJson = Schema.decodeUnknownSync(PodJson);
