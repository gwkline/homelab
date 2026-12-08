import type { Html } from "effect/ui/html";

export type StatusKind = "ok" | "warn" | "danger" | "info" | "neutral";

// A dot beside its label: colour never carries the meaning alone.
export const Status = <M>(h: Html.H<M>, status: StatusKind, label: string) =>
  h.span
    .attrs({ "data-status": status })
    .class("status")
    .children(h.span.attr("aria-hidden", "true").class("status-dot"), label);
