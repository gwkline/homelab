// The StatTile and SummaryStrip gallery entry: one strip showing the
// four shapes the primitive must get right — a live reading with a
// rising trend, a stale reading that says so, an absent value, and an
// unlinked plain tile. The shell's theme switch flips both themes over
// the same strip.
import { SummaryStrip } from "@homelab/design/StatTile";
import type { Html } from "effect/ui/html";

export const StatTileGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "StatTile" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("StatTile")),
      h.div.class("panel-body").children(
        SummaryStrip(h, {
          label: "Cluster summary",
          tiles: [
            {
              href: "#/requests",
              label: "Requests",
              state: "live",
              trend: { _tag: "ok", readings: [2, 3, 3, 5, 6, 7, 9] },
              unit: "req/s",
              value: "1,284",
            },
            {
              href: "#/queue",
              label: "Queue depth",
              state: "stale",
              value: "42",
            },
            {
              href: "#/errors",
              label: "Errors",
              value: undefined,
            },
            {
              label: "Uptime",
              unit: "days",
              value: "12",
            },
          ],
        })
      )
    );
