import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import {
  TopologyEdge,
  TopologyGraph,
  TopologyNode,
  TrafficWeight,
} from "../src/topology.ts";

const decodeNode = Schema.decodeUnknownResult(TopologyNode);
const encodeNode = Schema.encodeSync(TopologyNode);
const decodeEdge = Schema.decodeUnknownResult(TopologyEdge);
const encodeEdge = Schema.encodeSync(TopologyEdge);
const decodeWeight = Schema.decodeUnknownResult(TrafficWeight);
const encodeWeight = Schema.encodeSync(TrafficWeight);
const decodeGraph = Schema.decodeUnknownResult(TopologyGraph);
const encodeGraph = Schema.encodeSync(TopologyGraph);

// The centrepiece's own nodes, named the way the feed names them: the one
// machine the cluster runs plus a workload that has a namespace. Health is
// what the feed derives from the object behind the node.
const machine = {
  health: "healthy",
  id: "machine/server",
  kind: "machine",
  label: "server",
} as const;

const panel = {
  health: "degraded",
  id: "workload/agents/panel",
  kind: "workload",
  label: "panel",
  namespace: "agents",
} as const;

const hermes = {
  health: "unknown",
  id: "workload/agents/hermes",
  kind: "workload",
  label: "hermes",
  namespace: "agents",
} as const;

// Placement says the workload runs here; traffic carries the measured rate
// in either direction and only exists when there is a reading.
const placement = {
  from: "workload/agents/panel",
  kind: "placement",
  to: "machine/server",
} as const;

const traffic = {
  from: "workload/agents/hermes",
  kind: "traffic",
  to: "workload/agents/panel",
  weight: 1250.5,
} as const;

it("decodes the graph's nodes and edges unchanged", () => {
  for (const sample of [machine, panel, hermes]) {
    const decoded = decodeNode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.id);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
  for (const sample of [placement, traffic]) {
    const decoded = decodeEdge(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.kind);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("a machine node has no namespace; a workload keeps its own", () => {
  assert.isFalse("namespace" in Result.getOrThrow(decodeNode(machine)));
  assert.equal(Result.getOrThrow(decodeNode(panel)).namespace, "agents");
});

it("a node kind or health outside the graph's sets is an issue", () => {
  for (const kind of ["pod", "service", "Machine", ""]) {
    assert.isTrue(Result.isFailure(decodeNode({ ...machine, kind })), kind);
  }
  for (const health of ["progressing", "ready", "ok", ""]) {
    assert.isTrue(Result.isFailure(decodeNode({ ...machine, health })), health);
  }
});

it("an empty node id, label or workload namespace is an issue", () => {
  for (const sample of [
    { ...machine, id: "" },
    { ...machine, label: "" },
    { ...panel, namespace: "" },
  ]) {
    assert.isTrue(Result.isFailure(decodeNode(sample)));
  }
});

it("a missing node field is an issue", () => {
  for (const sample of [
    { ...machine, id: undefined },
    { ...machine, kind: undefined },
    { ...machine, label: undefined },
    { ...machine, health: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decodeNode(sample)));
  }
});

it("a traffic edge without a reading is an issue, never an edge with no flow", () => {
  const unmeasured = { from: traffic.from, kind: traffic.kind, to: traffic.to };
  assert.isTrue(Result.isFailure(decodeEdge(unmeasured)));
});

it("a negative, infinite or non-numeric traffic weight is an issue", () => {
  for (const weight of [
    -0.001,
    -1,
    Number.POSITIVE_INFINITY,
    Number.NaN,
    "1",
  ]) {
    assert.isTrue(
      Result.isFailure(decodeEdge({ ...traffic, weight })),
      `${weight}`
    );
  }
});

it("an edge kind outside the graph's set is an issue", () => {
  assert.isTrue(
    Result.isFailure(decodeEdge({ ...placement, kind: "ownership" }))
  );
});

it("a graph carries both edge kinds unchanged", () => {
  const sample = {
    edges: [placement, traffic],
    nodes: [machine, panel, hermes],
  } as const;
  assert.deepEqual(Result.getOrThrow(decodeGraph(sample)), sample);
});

it.prop(
  "nodes round-trip through encode then decode",
  [TopologyNode],
  ([node]) => {
    const decoded = decodeNode(encodeNode(node));
    assert.isTrue(Result.isSuccess(decoded));
    assert.deepEqual(Result.getOrThrow(decoded), node);
  },
  { arbitrary: { runs: 200, seed: "dm-26-node-encode-decode" } }
);

it.prop(
  "nodes round-trip through decode then encode",
  [TopologyNode],
  ([node]) => {
    const encoded = encodeNode(node);
    const decoded = Result.getOrThrow(decodeNode(encoded));
    assert.deepEqual(encodeNode(decoded), encoded);
  },
  { arbitrary: { runs: 200, seed: "dm-26-node-decode-encode" } }
);

it.prop(
  "edges round-trip through encode then decode",
  [TopologyEdge],
  ([edge]) => {
    const decoded = decodeEdge(encodeEdge(edge));
    assert.isTrue(Result.isSuccess(decoded));
    assert.deepEqual(Result.getOrThrow(decoded), edge);
  },
  { arbitrary: { runs: 200, seed: "dm-26-edge-encode-decode" } }
);

it.prop(
  "edges round-trip through decode then encode",
  [TopologyEdge],
  ([edge]) => {
    const encoded = encodeEdge(edge);
    const decoded = Result.getOrThrow(decodeEdge(encoded));
    assert.deepEqual(encodeEdge(decoded), encoded);
  },
  { arbitrary: { runs: 200, seed: "dm-26-edge-decode-encode" } }
);

it.prop(
  "traffic weights round-trip through encode then decode",
  [TrafficWeight],
  ([weight]) => {
    const decoded = decodeWeight(encodeWeight(weight));
    assert.isTrue(Result.isSuccess(decoded));
    assert.deepEqual(Result.getOrThrow(decoded), weight);
  },
  { arbitrary: { runs: 200, seed: "dm-26-weight-encode-decode" } }
);

it.prop(
  "traffic weights round-trip through decode then encode",
  [TrafficWeight],
  ([weight]) => {
    const encoded = encodeWeight(weight);
    const decoded = Result.getOrThrow(decodeWeight(encoded));
    assert.deepEqual(encodeWeight(decoded), encoded);
  },
  { arbitrary: { runs: 200, seed: "dm-26-weight-decode-encode" } }
);

it.prop(
  "graphs round-trip through encode then decode",
  [TopologyGraph],
  ([graph]) => {
    const decoded = decodeGraph(encodeGraph(graph));
    assert.isTrue(Result.isSuccess(decoded));
    assert.deepEqual(Result.getOrThrow(decoded), graph);
  },
  { arbitrary: { runs: 200, seed: "dm-26-graph-encode-decode" } }
);

it.prop(
  "graphs round-trip through decode then encode",
  [TopologyGraph],
  ([graph]) => {
    const encoded = encodeGraph(graph);
    const decoded = Result.getOrThrow(decodeGraph(encoded));
    assert.deepEqual(encodeGraph(decoded), encoded);
  },
  { arbitrary: { runs: 200, seed: "dm-26-graph-decode-encode" } }
);
