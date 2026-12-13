import { Data, Muted } from "@homelab/design/Text";
// The Text primitives' gallery entry: the data face and the muted
// face, the two voices every page speaks with.
import type { Html } from "effect/ui/html";

export const TextGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Text" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Text")),
      h.div
        .class("panel-body")
        .children(
          h.p.children(Data(h, "3.2 TiB")),
          h.p.children(Muted(h, "the muted voice carries what a page explains"))
        )
    );
