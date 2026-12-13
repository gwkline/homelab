// The Tabs gallery entry: one tablist with three panels, the first active.
// The active value is a prop here rather than a page's search, so the
// specimen shows the selected face without wiring a router. The shell's
// theme switch flips the whole page, so these read in both themes.
import { Tabs } from "@homelab/design/Tabs";
import type { Html } from "effect/ui/html";

export const TabsGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Tabs" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Tabs")),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "One tablist, one panel shown. The page owns the active value, and turns a selection into a search change only when it chooses to."
          ),
        Tabs(h, {
          active: "overview",
          tabs: [
            {
              content: h.p.children(
                "A cluster's shape at a glance: nodes, readiness and load."
              ),
              label: "Overview",
              value: "overview",
            },
            {
              content: h.p.children(
                "The workloads running across the cluster and where they sit."
              ),
              label: "Workloads",
              value: "workloads",
            },
            {
              content: h.p.children("Settings are read-only in this build."),
              disabled: true,
              label: "Settings",
              value: "settings",
            },
          ],
        })
      )
    );
