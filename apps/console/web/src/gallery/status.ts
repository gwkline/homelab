// The Status primitive's gallery entry: every kind the vocabulary
// carries, once, with the word that always rides beside the colour.
import type { StatusKind } from "@homelab/design/Status";
import { Status } from "@homelab/design/Status";
import type { Html } from "effect/ui/html";

export const StatusGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Status" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Status")),
      h.div
        .class("panel-body")
        .children(
          (["ok", "warn", "danger", "info", "neutral"] as const).map(
            (kind: StatusKind) =>
              h.p
                .attrs({ "data-gallery-kind": kind })
                .children(Status(h, kind, kind))
          )
        )
    );
