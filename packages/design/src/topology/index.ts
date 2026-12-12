import type { Html } from "effect/ui/html";

import { layoutTopology } from "./layout.ts";
import type { TopologyEdge, TopologyNode } from "./layout.ts";

import "./topology.css";

export { layoutTopology } from "./layout.ts";
export type { TopologyEdge, TopologyNode } from "./layout.ts";

// The topology's controls are the caller's state, both directions:
// the pan and the zoom the page owns (a wheel or a drag is the page's
// own wiring), and the messages this surface emits. The primitive
// renders the graph from data; it never measures, never listens.
export interface TopologyOptions<M> {
  readonly edges: readonly TopologyEdge[];
  readonly label: string;
  readonly nodes: readonly TopologyNode[];
  // The pan offset in viewBox units and the zoom scale: data in,
  // applied to one group transform.
  readonly pan?: Point | undefined;
  readonly zoom?: number | undefined;
  readonly onNode?: ((id: string) => M) | undefined;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

// The node's shape: a rounded box with its label, the status colour
// on the box's edge, and — when the caller listens — a focusable
// surface that names the node. The label carries the meaning; the
// colour reinforces it.
const Node = <M>(
  h: Html.H<M>,
  entry: {
    readonly node: TopologyNode;
    readonly position: Point;
  },
  onNode: ((id: string) => M) | undefined
) => {
  const { node, position } = entry;
  // The group carries no attributes — the kit's svg schema gives it
  // none — so the position rides each child's own geometry and the
  // status rides the box's data attribute, where the tokens key on it.
  const at = { x: position.x - 80, y: position.y - 20 };
  const shape = h.rect
    .attrs({
      "data-status": node.status ?? "unknown",
      height: "40",
      rx: "8",
      width: "160",
      x: String(at.x),
      y: String(at.y),
    })
    .class("topology-node-box");
  // The kit's text element does not render under the test host; a
  // tspan does, and the anchor belongs to the stylesheet anyway.
  const text = h.tspan
    .attrs({
      x: String(position.x),
      y: String(position.y + 5),
    })
    .class("topology-node-label")
    .children(node.label);
  return onNode === undefined
    ? h.g.class("topology-node").children(shape, text)
    : h.g
        .class("topology-node")
        .on("click", onNode(node.id))
        .children(shape, text);
};

// The topology graph (DS-39): layered by the caller's own grouping,
// edges curved with the caller's traffic weights as thickness, the
// flow animated and turned off under the reduced-motion contract the
// whole repo shares. The text alternative speaks the graph as edges,
// because a person who cannot see the picture can still hear the
// structure.
export const Topology = <M>(h: Html.H<M>, options: TopologyOptions<M>) => {
  const layout = layoutTopology(options.nodes, options.edges);
  const pan = options.pan ?? { x: 0, y: 0 };
  const zoom = options.zoom ?? 1;
  const words = options.edges
    .map((edge) => `${edge.from} → ${edge.to}`)
    .join(", ");
  return h.div
    .attrs({
      "aria-label":
        `${options.label}. ${options.nodes.length} nodes, ` +
        `${options.edges.length} edges. ${words}.`,
      role: "img",
      // The frame scrolls both ways: a topology is a map, and the
      // keyboard deserves the same travel the pointer gets.
      tabindex: "0",
    })
    .class("topology-frame")
    .children(
      // Pan and zoom ride the viewBox itself — the kit's svg schema
      // gives the group no attributes of its own, so the frame's own
      // window moves instead: one attribute, the whole graph's travel.
      h.svg
        .attrs({
          "aria-hidden": "true",
          viewBox:
            zoom === 1 && pan.x === 0 && pan.y === 0
              ? `0 0 ${layout.width} ${layout.height}`
              : `${-pan.x / zoom} ${-pan.y / zoom} ` +
                `${layout.width / zoom} ${layout.height / zoom}`,
        })
        .class("topology-svg")
        .children(
          h.g.children(
            ...layout.edges.map((edge) =>
              h.path
                .attrs({
                  d: edge.d,
                  "stroke-width": String(edge.thickness),
                })
                .class("topology-edge")
            ),
            ...layout.nodes.map((entry) => Node(h, entry, options.onNode))
          )
        ),
      options.nodes.length === 0
        ? h.p
            .attr("role", "status")
            .class("topology-empty")
            .children("Nothing to draw — the graph is empty.")
        : null
    );
};
