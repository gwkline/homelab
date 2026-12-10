// The keyboard shortcut gallery: the registry the layer binds, shown as
// the help overlay it renders, plus one declared binding called out in
// words. The overlay renders in place so a screenshot can read it; the
// shell's theme toggle repaints the keys and descriptions like the rest of
// the page.
import type { KeyboardShortcut } from "@homelab/design/Keyboard";
import { KeyboardHelp } from "@homelab/design/Keyboard";
import type { Html } from "effect/ui/html";

const SHORTCUTS: readonly KeyboardShortcut[] = [
  { description: "Go to Machines", key: "g m" },
  { description: "Go to Pods", key: "g p" },
  { description: "Open the command palette", key: "mod k" },
  { description: "Focus the search field", key: "/" },
  { description: "Show keyboard shortcuts", key: "?" },
];

export const KeyboardGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Keyboard shortcuts" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Keyboard shortcuts")),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "The layer binds the declared keys and emits one typed message per match; the page decides what each means. The help overlay renders the same registry."
          ),
        h.p
          .class("keyboard-gallery-note")
          .children(
            "Declared: ",
            h.kbd.class("keyboard-gallery-key").children("g m"),
            " goes to Machines."
          ),
        KeyboardHelp(h, {
          open: true,
          shortcuts: SHORTCUTS,
          topLayer: false,
        })
      )
    );
