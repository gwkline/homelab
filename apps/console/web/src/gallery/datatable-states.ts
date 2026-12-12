import { TableStates } from "@homelab/design/DataTable/States";
// The DataTable states' gallery entry (DS-22): a pure fragment — the
// states ARE static shapes, so every specimen renders from data. Live
// deliberately renders nothing, which is the contract: a healthy
// table needs no banner, and the gallery says so instead of pretending
// a specimen for it.
import type { Html } from "effect/ui/html";

export const DataTableStatesGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "DataTable states" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("DataTable states")),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "A live table says nothing — no banner, no skeleton. The other three states:"
          ),
        TableStates(h, {
          loading: { columns: 4, label: "Loading machines" },
          state: { kind: "loading" },
        }),
        TableStates(h, {
          state: {
            kind: "error",
            reason:
              "The Kubernetes API refused this read — usage columns are blank.",
          },
        }),
        TableStates(h, {
          state: {
            kind: "stale",
            since: "as of 14:02 — two minutes behind",
          },
        }),
        h.p
          .class("muted")
          .children(
            "Stale keeps the data on screen below the banner; error and loading show nothing else, because there is nothing else to show."
          )
      )
    );
