import { Schema } from "effect";

// The two things the overview centrepiece draws. The set is closed so layout
// and styling branch on a known value instead of string matching; adding a
// third kind is a deliberate change to this schema and the renderer together.
export const TopologyNodeKind = Schema.Literals(["machine", "workload"]);
export type TopologyNodeKind = typeof TopologyNodeKind.Type;

// The health a graph node shows. The feed derives it from the machine or
// workload behind the node, but the graph carries it so the centrepiece can
// surface a problem without a second lookup and without inventing a state
// the source did not report.
export const TopologyNodeHealth = Schema.Literals([
  "healthy",
  "degraded",
  "failed",
  "unknown",
]);
export type TopologyNodeHealth = typeof TopologyNodeHealth.Type;

// A graph node is a machine or a workload. The id is unique within one graph
// and stable across refreshes; edges name endpoints by this id, so layout
// never depends on array position. It is non-empty because an empty id can
// neither identify a node nor be named by an edge.
export const TopologyNode = Schema.Struct({
  health: TopologyNodeHealth,
  id: Schema.NonEmptyString,
  kind: TopologyNodeKind,
  label: Schema.NonEmptyString,
  // Only a workload belongs to a namespace. It is absent for a machine
  // rather than an empty string, so the UI can tell "no namespace" from a
  // real one.
  namespace: Schema.optionalKey(Schema.NonEmptyString),
});
export type TopologyNode = typeof TopologyNode.Type;

// A flow's weight: observed bytes per second along one direction of an edge.
// A negative rate cannot happen, so the value is required and a negative one
// is an issue rather than being clamped to zero.
export const TrafficWeight = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0)
);
export type TrafficWeight = typeof TrafficWeight.Type;

// An edge is either placement (a workload runs on a machine) or traffic (a
// measured flow between two nodes). This is a union rather than one struct
// with an optional weight, so an edge cannot claim to be traffic without a
// reading or carry a weight it has no measurement for. A flow with no reading
// produces no edge at all.
export const TopologyPlacement = Schema.Struct({
  from: Schema.NonEmptyString,
  kind: Schema.Literals(["placement"]),
  to: Schema.NonEmptyString,
});
export type TopologyPlacement = typeof TopologyPlacement.Type;

export const TopologyTraffic = Schema.Struct({
  from: Schema.NonEmptyString,
  kind: Schema.Literals(["traffic"]),
  to: Schema.NonEmptyString,
  weight: TrafficWeight,
});
export type TopologyTraffic = typeof TopologyTraffic.Type;

export const TopologyEdge = Schema.Union([TopologyPlacement, TopologyTraffic]);
export type TopologyEdge = typeof TopologyEdge.Type;

// The whole graph the overview renders. Node and edge order is the feed's to
// choose; the UI sorts what it needs.
export const TopologyGraph = Schema.Struct({
  edges: Schema.Array(TopologyEdge),
  nodes: Schema.Array(TopologyNode),
});
export type TopologyGraph = typeof TopologyGraph.Type;
