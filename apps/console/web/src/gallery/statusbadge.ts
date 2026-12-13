// The StatusBadge and StatusDot gallery entry: every kind as a badge and
// every kind as a labelled dot, so both renderings speak the whole
// vocabulary in either theme.
import type { StatusKind } from "@homelab/design/Status";
import { StatusBadge, StatusDot, statusKinds } from "@homelab/design/Status";
import type { Html } from "effect/ui/html";

import { GalleryHeading } from "./heading.ts";

export const StatusBadgeGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Status badge" })
    .class("panel")
    .children(
      GalleryHeading(h, "Status badge"),
      h.div.class("panel-body").children(
        h.p.class("muted").children("Every kind as a badge:"),
        statusKinds.map((kind: StatusKind) =>
          h.p
            .attrs({ "data-gallery-kind": kind })
            .children(StatusBadge(h, kind))
        ),
        h.p.class("muted").children("Every kind as a dot with its label:"),
        statusKinds.map((kind: StatusKind) =>
          h.p
            .attrs({ "data-gallery-kind": kind })
            .children(StatusDot(h, kind, kind))
        )
      )
    );
