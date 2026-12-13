import { Schema } from "effect";

// Kubelet reports one of these five condition types; custom controllers may
// add their own, and an unrecognised type must not be folded into a known
// one, so the set stays closed and an unknown type fails the decode.
export const NodeConditionType = Schema.Literals([
  "Ready",
  "MemoryPressure",
  "DiskPressure",
  "PIDPressure",
  "NetworkUnavailable",
]);
export type NodeConditionType = typeof NodeConditionType.Type;

// A condition is either established, refuted, or unknown because the node
// controller has not heard from the kubelet recently.
export const NodeConditionStatus = Schema.Literals([
  "True",
  "False",
  "Unknown",
]);
export type NodeConditionStatus = typeof NodeConditionStatus.Type;

// The reason and message fields are only present on some conditions, and
// the timestamps only on conditions the kubelet itself wrote. An absent
// value stays null: the UI can say it is absent, while an empty string
// would claim the API sent one.
export const NodeCondition = Schema.Struct({
  lastHeartbeatTime: Schema.NullOr(Schema.String),
  lastTransitionTime: Schema.NullOr(Schema.String),
  message: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  status: NodeConditionStatus,
  type: NodeConditionType,
});
export type NodeCondition = typeof NodeCondition.Type;

// A taint tells the scheduler whether it may place new pods (NoSchedule,
// PreferNoSchedule) and whether the node controller must evict running ones
// (NoExecute). These are the only effects the API defines.
export const NodeTaintEffect = Schema.Literals([
  "NoSchedule",
  "PreferNoSchedule",
  "NoExecute",
]);
export type NodeTaintEffect = typeof NodeTaintEffect.Type;

// The API adds timeAdded only for taints the node controller created, and
// value only for taints that carry one; both stay null when absent.
export const NodeTaint = Schema.Struct({
  effect: NodeTaintEffect,
  key: Schema.String,
  timeAdded: Schema.NullOr(Schema.String),
  value: Schema.NullOr(Schema.String),
});
export type NodeTaint = typeof NodeTaint.Type;

// The address types the API defines. Hostname and the two IP forms are what
// a bare-metal k3s node normally reports; the DNS forms appear on nodes
// registered by cloud providers.
export const NodeAddressType = Schema.Literals([
  "Hostname",
  "InternalIP",
  "ExternalIP",
  "InternalDNS",
  "ExternalDNS",
]);
export type NodeAddressType = typeof NodeAddressType.Type;

export const NodeAddress = Schema.Struct({
  address: Schema.String,
  type: NodeAddressType,
});
export type NodeAddress = typeof NodeAddress.Type;

// Resource names are an open set (cpu, memory, pods, ephemeral-storage,
// hugepages-*, and vendor device names), so they stay a record rather than
// a literal union. Quantities stay the API's own strings so a consumer can
// parse them with the shared quantity helpers without this schema rounding
// or inventing a number; a missing resource is an absent key, never zero.
export const NodeResourceList = Schema.Record(Schema.String, Schema.String);
export type NodeResourceList = typeof NodeResourceList.Type;

// Kubelet reports runtime.GOARCH as the architecture, so the values are
// Go's architecture names rather than an arbitrary string.
export const NodeArchitecture = Schema.Literals([
  "386",
  "amd64",
  "arm",
  "arm64",
  "loong64",
  "mips",
  "mips64",
  "mips64le",
  "mipsle",
  "ppc64",
  "ppc64le",
  "riscv64",
  "s390x",
]);
export type NodeArchitecture = typeof NodeArchitecture.Type;

// Kubernetes only runs kubelets on Linux and Windows today.
export const NodeOperatingSystem = Schema.Literals(["linux", "windows"]);
export type NodeOperatingSystem = typeof NodeOperatingSystem.Type;

// The system information the API reports as nodeInfo: the versions and
// platform a machine page shows. Every field is required in the API's own
// object, so a missing field is a malformed node rather than a version
// this schema should invent.
export const NodeVersions = Schema.Struct({
  architecture: NodeArchitecture,
  containerRuntimeVersion: Schema.String,
  kernelVersion: Schema.String,
  kubeProxyVersion: Schema.String,
  kubeletVersion: Schema.String,
  operatingSystem: NodeOperatingSystem,
  osImage: Schema.String,
});
export type NodeVersions = typeof NodeVersions.Type;

// A node as the panel presents it: the projection of a Kubernetes node the
// machine list and detail pages work from. The k8s boundary flattens the
// API's spec and status into this shape and lifts creationTimestamp out of
// metadata. Unschedulable is the API's cordon flag, named for what it
// means rather than for the field it comes from.
export const Node = Schema.Struct({
  addresses: Schema.Array(NodeAddress),
  allocatable: NodeResourceList,
  capacity: NodeResourceList,
  conditions: Schema.Array(NodeCondition),
  // ISO 8601, as the API returns it.
  created: Schema.String,
  name: Schema.String,
  taints: Schema.Array(NodeTaint),
  unschedulable: Schema.Boolean,
  versions: NodeVersions,
});
export type Node = typeof Node.Type;
