// The Button gallery: every variant and size in every state the
// primitive owns, so one screenshot shows the whole matrix. The theme
// switch on the shell flips both themes; the gallery renders once.
import type { ButtonSize, ButtonVariant } from "@homelab/design/Button";
import { Button, buttonSizes, buttonVariants } from "@homelab/design/Button";
import type { Html } from "effect/ui/html";

const row = <M>(h: Html.H<M>, variant: ButtonVariant, size: ButtonSize) =>
  h.div
    .attrs({ "data-gallery-size": size, "data-gallery-variant": variant })
    .class("button-gallery-row")
    .children(
      h.span.class("muted").children(`${variant} · ${size}`),
      Button(h, { label: "Save", size, variant }),
      Button(h, { icon: "search", label: "Search", size, variant }),
      Button(h, { label: "Saving", loading: true, size, variant }),
      Button(h, { disabled: true, label: "Disabled", size, variant })
    );

export const ButtonGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Button" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Button")),
      h.div
        .class("panel-body")
        .children(
          buttonVariants.flatMap((variant) =>
            buttonSizes.map((size) => row(h, variant, size))
          )
        )
    );
