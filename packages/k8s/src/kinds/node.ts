// The Node kind: the API server's object decoded into the domain's Node
// (DM-02), registered so the generic list-and-watch serves it. The
// enumerated fields come from the domain schemas themselves, so the
// boundary and the domain cannot disagree about what a node may say.
import type { Node } from "@homelab/domain/node";
import {
  NodeAddressType,
  NodeArchitecture,
  NodeConditionStatus,
  NodeConditionType,
  NodeOperatingSystem,
  NodeResourceList,
  NodeTaintEffect,
} from "@homelab/domain/node";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import { registerKind } from "../registry.ts";
import type { KindSpec } from "../registry.ts";

// The API's node, reduced to what the domain reads. Everything the API
// sometimes omits stays optional; a stripped object still decodes to empty
// lists and records rather than inventing zero-valued readings.
const NodeJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    name: Schema.String,
  }),
  spec: Schema.Struct({
    taints: Schema.optional(
      Schema.Array(
        Schema.Struct({
          effect: NodeTaintEffect,
          key: Schema.String,
          timeAdded: Schema.optional(Schema.NullOr(Schema.String)),
          value: Schema.optional(Schema.NullOr(Schema.String)),
        })
      )
    ),
    unschedulable: Schema.optional(Schema.Boolean),
  }),
  status: Schema.Struct({
    addresses: Schema.optional(
      Schema.Array(
        Schema.Struct({
          address: Schema.String,
          type: NodeAddressType,
        })
      )
    ),
    allocatable: Schema.optional(NodeResourceList),
    capacity: Schema.optional(NodeResourceList),
    conditions: Schema.optional(
      Schema.Array(
        Schema.Struct({
          lastHeartbeatTime: Schema.optional(Schema.NullOr(Schema.String)),
          lastTransitionTime: Schema.optional(Schema.NullOr(Schema.String)),
          message: Schema.optional(Schema.NullOr(Schema.String)),
          reason: Schema.optional(Schema.NullOr(Schema.String)),
          status: NodeConditionStatus,
          type: NodeConditionType,
        })
      )
    ),
    // nodeInfo is required because the domain's Node versions are: a node
    // without them is malformed, not a version worth inventing.
    nodeInfo: Schema.Struct({
      architecture: NodeArchitecture,
      containerRuntimeVersion: Schema.String,
      kernelVersion: Schema.String,
      kubeProxyVersion: Schema.String,
      kubeletVersion: Schema.String,
      operatingSystem: NodeOperatingSystem,
      osImage: Schema.String,
    }),
  }),
});

// The pure projection from the API's node to the domain's Node. A field
// the API omitted becomes the empty reading (no address, no resource, no
// condition detail) or the API's own default for a state flag; nothing is
// clamped and nothing is guessed at.
const nodeFromNodeJson = (json: typeof NodeJson.Type): Node => ({
  addresses: json.status.addresses ?? [],
  allocatable: json.status.allocatable ?? {},
  capacity: json.status.capacity ?? {},
  conditions: (json.status.conditions ?? []).map((condition) => ({
    lastHeartbeatTime: condition.lastHeartbeatTime ?? null,
    lastTransitionTime: condition.lastTransitionTime ?? null,
    message: condition.message ?? null,
    reason: condition.reason ?? null,
    status: condition.status,
    type: condition.type,
  })),
  created: json.metadata.creationTimestamp,
  name: json.metadata.name,
  taints: (json.spec.taints ?? []).map((taint) => ({
    effect: taint.effect,
    key: taint.key,
    timeAdded: taint.timeAdded ?? null,
    value: taint.value ?? null,
  })),
  // The API only writes unschedulable when a node is cordoned; absent is
  // the schedulable state, not a missing reading.
  unschedulable: json.spec.unschedulable === true,
  versions: json.status.nodeInfo,
});

// One node object becomes a domain Node, or a typed decode failure that
// the watch skips and logs: an object the API's own contract rejects must
// never fail the attempt against every later object.
export const decodeNode = (
  json: unknown
): Effect.Effect<Node, KubernetesError> =>
  Schema.decodeUnknownEffect(NodeJson)(json).pipe(
    Effect.map(nodeFromNodeJson),
    Effect.mapError(() =>
      kubernetesError("decode", "a node object did not match the API contract")
    )
  );

export const nodeKind: KindSpec<Node> = {
  clusterScoped: true,
  decode: decodeNode,
  name: "nodes",
  path: "/api/v1/nodes",
};

registerKind(nodeKind);
