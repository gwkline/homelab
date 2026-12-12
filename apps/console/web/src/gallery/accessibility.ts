// The accessibility utilities' gallery entry: the skip link in the focused
// face a keyboard user sees, pointed at the shell's main landmark, and a
// specimen line whose count only assistive technology reads. The shell's
// theme switch flips the whole page, so both themes come from the same markup.
import { SkipLink, VisuallyHidden } from "@homelab/design/Accessibility";
import type { Html } from "effect/ui/html";

export const AccessibilityGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Accessibility" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Accessibility")),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "The skip link is a real anchor before the content: it is the first Tab stop, stays off screen until focus, and lands on main#main. The ring is keyed to :focus-visible, so a pointer press never removes it from the next keyboard stop."
          ),
        h.div
          .class("accessibility-gallery-stage")
          .children(
            SkipLink(h, { defaultShown: true }),
            h.p
              .class("accessibility-gallery-main")
              .children(
                'The main landmark this link targets: the shell\'s <main id="main">.'
              )
          ),
        h.p.class("muted").children(
          "Visually hidden text stays in the DOM so assistive technology reads it: the line below carries a status count only a screen reader hears.",
          VisuallyHidden(h, {
            children: "Twelve machines are ready.",
          })
        )
      )
    );
