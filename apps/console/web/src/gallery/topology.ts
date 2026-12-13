import { Topology } from "@homelab/design/Topology";
import type { TopologyEdge, TopologyNode } from "@homelab/design/Topology";
// The topology's gallery entry (DS-39): a static fragment — the
// layout is deterministic, so the specimen renders from data alone:
// two layers, three edges with weights, one node in each status word
// the palette knows. The flow animation rides the reduced-motion
// contract the harness enforces.
import type { Html } from "effect/ui/html";

const nodes: readonly TopologyNode[] = [
  { id: "server", label: "server", layer: "machines", status: "ok" },
  { id: "agent-1", label: "agent-1", layer: "machines", status: "warn" },
  { id: "build-1", label: "build-1", layer: "machines", status: "danger" },
  { id: "panel", label: "panel", layer: "workloads" },
  { id: "knowledge", label: "knowledge", layer: "workloads" },
  { id: "factory", label: "factory", layer: "workloads" },
];

const edges: readonly TopologyEdge[] = [
  { from: "server", to: "panel", weight: 0.8 },
  { from: "server", to: "knowledge", weight: 0.4 },
  { from: "agent-1", to: "factory", weight: 0.6 },
  { from: "build-1", to: "factory", weight: 0.2 },
];

export const TopologyGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Topology" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Topology")),
      h.div
        .class("panel-body")
        .children(
          h.p
            .class("muted")
            .children(
              "Machines into workloads, the traffic weights as the lines' thickness, the flow under the reduced-motion contract. Pan and zoom are the page's own state, ridden here at rest."
            ),
          Topology(h, { edges, label: "the gallery's fixture graph", nodes })
        )
    );
