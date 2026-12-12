import { Schema } from "effect";
import type { Html } from "effect/ui/html";

import "./statusbadge.css";

// The six words the whole console uses for status. One schema, so a badge
// and a dot can never disagree about what a status is, and no caller can
// invent a seventh kind with a different colour.
export const statusKinds = [
  "ok",
  "warn",
  "danger",
  "info",
  "neutral",
  "unknown",
] as const;

export const StatusKind = Schema.Literals(statusKinds);
export type StatusKind = typeof StatusKind.Type;

// A badge always spells the word out; colour only reinforces it. The
// caller may pass a more specific label, but the kind remains the default.
export const StatusBadge = <M>(
  h: Html.H<M>,
  kind: StatusKind,
  label: string = kind
) =>
  h.span.attrs({ "data-status": kind }).class("status-badge").children(label);

// A dot never stands alone: the label the caller supplies sits beside it,
// and the title repeats that word on hover. The dot itself is hidden from
// screen readers because the visible label already speaks the status.
export const StatusDot = <M>(h: Html.H<M>, kind: StatusKind, label: string) =>
  h.span
    .attrs({ "data-status": kind })
    .class("status")
    .children(
      h.span.attrs({ "aria-hidden": "true", title: label }).class("status-dot"),
      label
    );

// The seed's name keeps the shell's existing import rendering the same
// dot-plus-label shape.
export const Status = <M>(h: Html.H<M>, kind: StatusKind, label: string) =>
  StatusDot(h, kind, label);
