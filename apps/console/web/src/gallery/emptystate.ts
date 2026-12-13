// The EmptyState gallery entry: the reason with its one action and the
// reason alone, so both shapes render under the shell's theme switch. The
// action carries no handler here because a specimen shows a state; it does
// not run a page.
import { EmptyState } from "@homelab/design/EmptyState";
import type { Html } from "effect/ui/html";

export const EmptyStateGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "EmptyState" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("EmptyState")),
      h.div.class("panel-body").children(
        EmptyState(h, {
          action: { label: "Clear filters" },
          icon: "search",
          reason: "No machines match these filters",
        }),
        EmptyState(h, {
          icon: "server",
          reason: "No metrics source is configured",
        })
      )
    );
