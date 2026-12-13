// A preview that slides over the list without taking it away. The list
// stays alive behind the drawer, so the drawer is a non-modal dialog: no
// focus trap, no inert page, and an explicit aria-modal="false" rather
// than the absence of the attribute. The caller owns the open state, the
// title and the body; the drawer owns only the frame (header, close,
// scrollable body) and reports Escape and the close affordance as the
// caller's own message.
import { Effect } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Dismissal } from "effect/ui/kit";
import type { Input } from "effect/ui/View";

import { IconButton } from "../iconbutton/index.ts";

const FocusDrawer = Mount.make("FocusDrawer", {}, (node: HTMLElement) =>
  Effect.sync(() => node.focus()).pipe(Effect.as(Component.noop))
);

// The two ways this frame asks to close. A page that treats them the same
// can ignore the argument; one that keeps Escape separate still can.
export const drawerCloseReasons = ["close-press", "escape-key"] as const;
export type DrawerCloseReason = (typeof drawerCloseReasons)[number];

export interface DrawerOptions<M> {
  // Re-rendered on every pass, so a row that changes underneath an open
  // drawer updates the preview without the drawer keeping a copy.
  readonly body: Input<M>;
  // Absent leaves the close affordance and Escape inert, as a gallery
  // specimen; a page always wires them to close its own model.
  readonly onClose?: ((reason: DrawerCloseReason) => M | undefined) | undefined;
  readonly open: boolean;
  readonly title: string;
}

export const Drawer = <M>(h: Html.H<M>, options: DrawerOptions<M>) => {
  // Closed is absent, not hidden: the list behind must not inherit an
  // overlay it cannot see.
  if (!options.open) {
    return null;
  }
  const titleId = h.id("drawer-title");
  const close = (reason: DrawerCloseReason) => options.onClose?.(reason);
  return h.div
    .class("drawer")
    .onMount(
      Dismissal.TrackDismissal({ reasons: ["escape-key"] }).pipe(
        Mount.map(() => close("escape-key") ?? Component.noop)
      )
    )
    .children(
      // Decorative and pointer-transparent: the preview dims the list but
      // never intercepts the press that changes the row.
      h.div.class("drawer-backdrop").attrs({ "aria-hidden": "true" }),
      h.div
        .attrs({
          "aria-labelledby": titleId,
          "aria-modal": "false",
          // Focus lands here as the drawer opens, so Escape reaches the
          // keydown below without trapping the rest of the page.
          autofocus: "",
          role: "dialog",
          tabindex: "-1",
        })
        .class("drawer-panel")
        // The cancel keeps an Escape the panel handled from also reaching
        // the document layer below, so one press sends one message.
        .on(
          "keydown",
          (event: Html.KeyPayload) =>
            event.key === "Escape" ? close("escape-key") : undefined,
          { preventDefault: true }
        )
        // The list stays live, so focus may sit on the row behind the
        // preview. The outer dismissal layer also hears Escape there.
        .onMount(FocusDrawer({}))
        .children(
          h.div.class("drawer-header").children(
            h.h2.id(titleId).class("drawer-title").children(options.title),
            IconButton(h, {
              key: "close",
              onEmit: { Pressed: () => close("close-press") },
              props: {
                icon: "x",
                label: `Close ${options.title}`,
                tooltip: "Close",
              },
            })
          ),
          h.div.class("drawer-body").children(options.body)
        )
    );
};
