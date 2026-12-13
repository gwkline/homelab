// The topology's contract (DS-39): the layout is pure and
// deterministic — columns by the caller's layer order, rows spread
// evenly, edges curved with weights as thickness — and the graph
// renders its states as words and roles. Assertions run INSIDE the
// Effect scope: a TestHost root read after Effect.scoped completes
// sees an unmounted tree.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { Topology } from "../src/topology/index.ts";
import type { TopologyEdge, TopologyNode } from "../src/topology/layout.ts";
import { layoutTopology } from "../src/topology/layout.ts";

const nodes: readonly TopologyNode[] = [
  { id: "server", label: "server", layer: "machines", status: "ok" },
  { id: "agent-1", label: "agent-1", layer: "machines", status: "warn" },
  { id: "panel", label: "panel", layer: "workloads" },
  { id: "knowledge", label: "knowledge", layer: "workloads" },
];

const edges: readonly TopologyEdge[] = [
  { from: "server", to: "panel", weight: 0.8 },
  { from: "agent-1", to: "knowledge", weight: 0.3 },
  { from: "agent-1", to: "panel" },
];

describe("the layout", () => {
  it("places columns in the caller's first-seen order, rows evenly", () => {
    const layout = layoutTopology(nodes, edges);
    const server = layout.nodes.find((n) => n.node.id === "server");
    const panel = layout.nodes.find((n) => n.node.id === "panel");
    const knowledge = layout.nodes.find((n) => n.node.id === "knowledge");
    assert.isDefined(server);
    assert.isDefined(panel);
    assert.isDefined(knowledge);
    // machines first, workloads one column right.
    assert.isBelow(server?.position.x ?? 0, panel?.position.x ?? 0);
    assert.equal(panel?.position.x, knowledge?.position.x);
    assert.notEqual(panel?.position.y, knowledge?.position.y);
  });

  it("is deterministic: the same graph is the same layout", () => {
    const one = layoutTopology(nodes, edges);
    const two = layoutTopology(nodes, edges);
    assert.deepEqual(one, two);
  });

  it("scales thickness with the weight, and keeps quiet edges drawn", () => {
    const layout = layoutTopology(nodes, edges);
    const heavy = layout.edges.find((e) => e.edge.from === "server");
    const quiet = layout.edges.find(
      (e) => e.edge.from === "agent-1" && e.edge.to === "panel"
    );
    assert.isDefined(heavy);
    assert.isDefined(quiet);
    assert.isAbove(heavy?.thickness ?? 0, quiet?.thickness ?? 0);
    assert.isAtLeast(quiet?.thickness ?? 0, 1);
  });

  it("an edge to a node that does not exist is dropped, not guessed", () => {
    const layout = layoutTopology(nodes, [{ from: "server", to: "ghost" }]);
    assert.lengthOf(layout.edges, 0);
  });

  it("the extent grows with the graph's own size", () => {
    const layout = layoutTopology(nodes, edges);
    assert.isAbove(layout.width, 0);
    assert.isAbove(layout.height, 0);
  });
});

const ProbeMessage = UiSchema.TaggedEnum({ Quiet: {} });

const graphProbe = (options: {
  readonly empty: boolean;
  readonly pan?: { readonly x: number; readonly y: number };
}) =>
  Html.component({
    message: ProbeMessage,
    model: Schema.Null,
    name: "TopologyProbe",
  }).make({
    init: () => null,
    update: () => null,
    view: (h) =>
      h.div.children(
        Topology(h, {
          edges: options.empty ? [] : edges,
          label: "fixture graph",
          nodes: options.empty ? [] : nodes,
          onNode: () => ProbeMessage.Quiet(),
          pan: options.pan,
          zoom: options.pan === undefined ? undefined : 1.5,
        })
      ),
  });

describe("the graph", () => {
  it.effect(
    "renders one path per edge and one group per node, and speaks the graph",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(graphProbe({ empty: false }), {});
        const paths = Locator.all(root.container, Locator.tag("path"));
        assert.equal(paths.length, 3);
        const groups = Locator.all(
          root.container,
          Locator.className("topology-node")
        );
        assert.equal(groups.length, 4);
        const frame = root.get(Locator.attr("role", "img"));
        const words = frame.attrs?.["aria-label"] ?? "";
        assert.include(words, "fixture graph");
        assert.include(words, "server → panel");
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("pan and zoom ride the frame's own viewBox, as the data said", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        graphProbe({ empty: false, pan: { x: 20, y: -10 } }),
        {}
      );
      // The pan moved the window by the offset over the zoom, and the
      // zoom widened it: the numbers say exactly what the data said.
      const svg = root.get(Locator.tag("svg"));
      const viewBox = svg.attrs?.viewBox ?? "";
      assert.include(viewBox, "-13.333");
      assert.include(viewBox, "6.666");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("an empty graph is a sentence, never a blank frame", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(graphProbe({ empty: true }), {});
      const empty = root.get(Locator.className("topology-empty"));
      assert.include(Locator.textOf(empty), "the graph is empty");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
