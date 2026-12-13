// Toast notifications: a persistent live region that announces status
// messages without stealing focus. The primitive renders the list it is
// handed and emits one typed message per dismissal; it owns no clock, so
// the page decides when a toast auto-expires and simply hands back a
// shorter list. The region is rendered even for an empty stack, so the
// announcement has a listener before the first toast arrives.
import type { Html } from "effect/ui/html";

import { Button } from "../button/index.ts";
import { StatusBadge } from "../statusbadge/index.ts";
import type { StatusKind } from "../statusbadge/index.ts";

export interface ToastItem {
  // The caller's identity for the toast, stable across re-renders. The
  // stack keys and dismisses by it, never by position, so reversing the
  // list for newest-first display cannot misroute a dismissal.
  readonly id: string;
  // The shared status vocabulary; the badge spells the word so colour is
  // never the only signal.
  readonly kind: StatusKind;
  readonly message: string;
}

export interface ToastStackOptions<M> {
  // In arrival order, oldest first: the stack renders the newest on top.
  readonly toasts: readonly ToastItem[];
  // Absent leaves the dismiss control displayed but inert, as a gallery
  // specimen; a page always wires it to drop the toast from its model.
  readonly onDismiss?: ((id: string) => M | undefined) | undefined;
}

// Danger is the one kind urgent enough to interrupt a screen reader; every
// other kind waits its turn. The whole region carries one politeness, so
// the most severe kind in the stack decides it.
const politeness = (toasts: readonly ToastItem[]): "polite" | "assertive" =>
  toasts.some((toast) => toast.kind === "danger") ? "assertive" : "polite";

export const ToastStack = <M>(h: Html.H<M>, options: ToastStackOptions<M>) =>
  h.div
    .attrs({
      "aria-atomic": "false",
      "aria-live": politeness(options.toasts),
      // Only additions are worth announcing: a dismissal removes the node
      // the user just acted on, and re-reading the remaining stack would
      // talk over them.
      "aria-relevant": "additions",
    })
    .class("toast-region")
    .children(
      options.toasts.toReversed().map((toast) =>
        h.div
          .key(toast.id)
          .attrs({ "data-status": toast.kind, "data-toast-id": toast.id })
          .class("toast")
          .children(
            StatusBadge(h, toast.kind),
            h.p.class("toast-message").children(toast.message),
            Button(h, {
              label: "Dismiss",
              onClick: options.onDismiss?.(toast.id),
              size: "sm",
              variant: "ghost",
            })
          )
      )
    );
