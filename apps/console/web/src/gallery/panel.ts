import { Button } from "@homelab/design/Button";
import { Card, Panel, SectionHeader } from "@homelab/design/Panel";
import { Status } from "@homelab/design/Status";
import type { Html } from "effect/ui/html";

import { GalleryHeading } from "./heading.ts";

// The Panel family's gallery entry: the titled container, the same one
// with both slots filled, the lighter card and the bare header strip,
// so the vision reviewer sees every shape the family offers.
export const PanelGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Panel" })
    .class("panel")
    .children(
      GalleryHeading(h, "Panel"),
      h.div.class("panel-body").children(
        Panel(h, {
          children: h.p.children(
            "A panel is a section whose title is also its accessible name."
          ),
          title: "Header and body",
        }),
        Panel(h, {
          actions: Button(h, { label: "Open", size: "sm" }),
          children: h.p.children("Status and actions are the caller's slots."),
          status: Status(h, "ok", "live"),
          title: "Status and actions",
        }),
        Card(h, {
          children: h.p.children("The lighter sibling for tiled content."),
          title: "Card",
        }),
        SectionHeader(h, { title: "Bare section header" })
      )
    );
