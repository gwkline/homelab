// The IconButton gallery entry: the control alone, with a tooltip, with the
// tooltip open (the face a keyboard user sees on focus), and disabled. The
// open instance starts open because a screenshot can't hover or focus it.
import { IconButton } from "@homelab/design/IconButton";
import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

const slot = <M>(h: Html.H<M>, caption: string, control: Input<M>) =>
  h.div
    .style({
      alignItems: "center",
      display: "flex",
      flexDirection: "column",
      gap: "var(--s1)",
    })
    .children(h.span.class("muted").children(caption), control);

export const IconButtonGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "IconButton" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("IconButton")),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "An icon-only control carries its name in aria-label; the tooltip repeats that name visually on hover or keyboard focus, and Escape dismisses it."
          ),
        h.div
          .style({
            alignItems: "end",
            display: "flex",
            flexWrap: "wrap",
            gap: "var(--s6)",
          })
          .children(
            slot(
              h,
              "no tooltip",
              IconButton(h, {
                key: "plain",
                props: { icon: "power", label: "Restart" },
              })
            ),
            slot(
              h,
              "with tooltip",
              IconButton(h, {
                key: "tip",
                props: { icon: "power", label: "Restart", tooltip: "Restart" },
              })
            ),
            slot(
              h,
              "open (hover or focus)",
              IconButton(h, {
                key: "open",
                props: {
                  defaultOpen: true,
                  icon: "power",
                  label: "Restart",
                  tooltip: "Restart",
                },
              })
            ),
            slot(
              h,
              "disabled",
              IconButton(h, {
                key: "disabled",
                props: {
                  disabled: true,
                  icon: "power",
                  label: "Restart",
                  tooltip: "Restart",
                },
              })
            )
          )
      )
    );
