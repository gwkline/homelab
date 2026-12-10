// The CopyButton gallery entry: the control at rest, the confirmation a click
// produces, the failure a rejected write produces, and the inline value pair.
// The theme switch above the gallery flips both themes over these specimens;
// the seeded states exist because a screenshot cannot click.
import { CopyButton, CopyableValue } from "@homelab/design/CopyButton";
import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

const row = <M>(h: Html.H<M>, caption: string, control: Input<M>) =>
  h.div
    .class("copybutton-gallery-row")
    .children(h.span.class("muted").children(caption), control);

export const CopyButtonGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "CopyButton" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("CopyButton")),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "The name says what a press does; the confirmation is the name and a checkmark, not colour alone."
          ),
        row(
          h,
          "bare",
          CopyButton(h, {
            key: "bare",
            props: { label: "namespace", value: "prod" },
          })
        ),
        row(
          h,
          "mid-confirmation",
          CopyButton(h, {
            key: "copied",
            props: {
              initialStatus: "copied",
              label: "namespace",
              value: "prod",
            },
          })
        ),
        row(
          h,
          "failed",
          CopyButton(h, {
            key: "failed",
            props: {
              initialStatus: "failed",
              label: "namespace",
              value: "prod",
            },
          })
        ),
        row(
          h,
          "copyable inline value",
          CopyableValue(h, {
            key: "pair",
            props: { label: "namespace", value: "prod" },
          })
        )
      )
    );
