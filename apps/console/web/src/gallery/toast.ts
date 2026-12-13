// The toast gallery entry: three live-region announcements in arrival
// order, so the stack shows its newest-first ordering. The dismiss
// controls render as specimens without a handler — a gallery shows a
// state, it does not run a page — and the shell's theme switch flips the
// tokens underneath the same markup.
import type { ToastItem } from "@homelab/design/Toast";
import { ToastStack } from "@homelab/design/Toast";
import type { Html } from "effect/ui/html";

const SPECIMENS: readonly ToastItem[] = [
  { id: "saved", kind: "ok", message: "Deployment saved." },
  { id: "slow", kind: "warn", message: "Rollout is slower than usual." },
  { id: "failed", kind: "danger", message: "Pod web-01 failed to start." },
];

export const ToastGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Toast" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Toast")),
      h.div
        .class("panel-body")
        .children(
          h.p
            .class("muted")
            .children(
              "Announcements stack newest first in one live region; each carries its status word and a labelled dismiss control."
            ),
          ToastStack(h, { toasts: SPECIMENS })
        )
    );
