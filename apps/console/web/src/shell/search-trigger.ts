import { Icon } from "@homelab/design/Icon";
import type { Html } from "effect/ui/html";

export const SearchTrigger = <M>(h: Html.H<M>, onOpen: () => M) => {
  const shortcut = globalThis.navigator.platform
    .toLocaleLowerCase()
    .startsWith("mac")
    ? "⌘ K"
    : "Ctrl K";
  // ui-button: The palette trigger contains a platform-specific keyboard shortcut and search icon.
  return h.button
    .attrs({
      "aria-keyshortcuts": "Meta+K Control+K",
      id: "console-palette-trigger",
      type: "button",
    })
    .class("palette-trigger")
    .on("click", onOpen)
    .children(
      h.span.children("Search"),
      Icon(h, { name: "search" }),
      h.kbd.children(shortcut)
    );
};
