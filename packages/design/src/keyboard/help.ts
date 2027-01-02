import type { Html } from "effect/ui/html";

import { Dialog } from "../dialog/index.ts";
import type { DialogCloseReason } from "../dialog/index.ts";
import type { KeyboardShortcut } from "./index.ts";

export interface KeyboardHelpOptions<M> {
  readonly onClose?: ((reason: DialogCloseReason) => M | undefined) | undefined;
  readonly open: boolean;
  readonly shortcuts: readonly KeyboardShortcut[];
  readonly title?: string | undefined;
  // The gallery shows the overlay in place beside the rest of the page;
  // a page leaves this out so the kit's modal focus trap holds.
  readonly topLayer?: boolean | undefined;
}

// The help overlay renders the same registry as the bindings; Dialog handles
// Escape, focus and close requests.
export const KeyboardHelp = <M>(
  h: Html.H<M>,
  options: KeyboardHelpOptions<M>
) => {
  if (!options.open) {
    return null;
  }
  return Dialog(h, {
    children: h.dl
      .class("keyboard-help-list")
      .children(
        options.shortcuts.flatMap((shortcut) => [
          h.dt
            .key(shortcut.key)
            .class("keyboard-help-key")
            .children(h.kbd.children(shortcut.key)),
          h.dd
            .class("keyboard-help-description")
            .children(shortcut.description),
        ])
      ),
    onClose: options.onClose,
    open: true,
    title: options.title ?? "Keyboard shortcuts",
    topLayer: options.topLayer,
  });
};
