// The KeyValueGrid gallery entry: a two-column facts grid carrying the
// three shapes that matter — a copyable IP, an absent value marked with the
// repo's dash, and a value long enough to ellipsize. The shell's theme
// switch flips both themes over the same specimens.
import { KeyValueGrid } from "@homelab/design/KeyValueGrid";
import type { Html } from "effect/ui/html";

export const KeyValueGridGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "KeyValueGrid" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("KeyValueGrid")),
      h.div.class("panel-body").children(
        KeyValueGrid(h, {
          columns: 2,
          facts: [
            { copyable: true, term: "Address", value: "10.0.0.12" },
            { term: "Scheduled on", value: undefined },
            {
              term: "Machine ID",
              value:
                "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
            },
          ],
          label: "Machine facts",
        })
      )
    );
