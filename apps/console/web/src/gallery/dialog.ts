// The Dialog and ConfirmDialog gallery: a plain modal with an action, and a
// destructive confirmation whose name is half typed, so the disabled
// confirm and the mismatch copy are visible without a pointer. Both render
// in place because a screenshot cannot dismiss the first modal to reach the
// second; the shell's theme toggle repaints them like everything else.
import { ConfirmDialog, Dialog } from "@homelab/design/Dialog";
import type { Html } from "effect/ui/html";

export const DialogGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Dialog and ConfirmDialog" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(
          h.h2.class("panel-title").children("Dialog and ConfirmDialog")
        ),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "The plain dialog asks a question; the destructive confirmation names what it will remove and keeps its action disabled until the exact name is typed."
          ),
        h.div.class("dialog-gallery-row").children(
          Dialog(h, {
            action: { label: "Save" },
            children: h.p.children(
              "The namespace has unsaved changes. Saving replaces the current draft."
            ),
            description:
              "Saving updates every deployment that reads this namespace.",
            open: true,
            title: "Save namespace changes",
            topLayer: false,
          }),
          ConfirmDialog(h, {
            description: "This cannot be undone.",
            destructive: true,
            fieldId: "gallery-dialog-confirm-name",
            name: "prod-eu-west",
            open: true,
            title: "Delete namespace",
            topLayer: false,
            typed: "prod-eu-we",
          })
        )
      )
    );
