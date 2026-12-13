// The InlineAlert and Banner gallery entry (DS-27): the inline sentence,
// the banner with its one action, and the banner without, so both shapes
// speak the status vocabulary under the shell's theme switch. The action
// carries no handler here because a specimen shows a state; it does not
// run a page.
import { Banner, InlineAlert } from "@homelab/design/InlineAlert";
import type { Html } from "effect/ui/html";

export const InlineAlertGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "InlineAlert and Banner" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("InlineAlert and Banner")),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "A degraded source says what is down and what it costs, spells its status word, and marks whether the fact is new or standing."
          ),
        InlineAlert(h, {
          kind: "warn",
          reason:
            "VictoriaMetrics is unreachable — usage panels show no data since 14:02.",
          role: "alert",
        }),
        Banner(h, {
          action: { label: "Recheck" },
          kind: "danger",
          reason:
            "The Kubernetes API refused this read — machine rows are blank until it answers.",
        }),
        Banner(h, {
          kind: "info",
          reason:
            "Loki is catching up — recent log lines may arrive a minute late.",
          role: "status",
        })
      )
    );
