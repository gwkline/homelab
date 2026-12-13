// InlineAlert and Banner: the console's one way to say a data source is
// degraded. Both speak the toast's visual language — a neutral frame whose
// left bar carries the status colour — and both spell the status word, so
// colour never carries the fact alone. The inline form sits inside a
// sentence's flow; the banner spans its region at full width and may offer
// one action. The caller's reason is always the full sentence, never a
// bare "Error", because the reader needs to know what degraded and what it
// costs. Dismissal is the page's typed message: the primitive owns no
// state and only emits what the caller wired.
import { Schema } from "effect";
import type { Html } from "effect/ui/html";

import { Button } from "../button/index.ts";
import { StatusBadge } from "../statusbadge/index.ts";
import type { StatusKind } from "../statusbadge/index.ts";

// How loudly a degraded-source fact is announced. "alert" interrupts
// because the fact just became true; "status" waits because it is standing
// information the page chose to mark. Only the page knows which render is
// news, so the caller picks and "status" is the safe default.
export const inlineAlertRoles = ["alert", "status"] as const;
export const InlineAlertRole = Schema.Literals(inlineAlertRoles);
export type InlineAlertRole = typeof InlineAlertRole.Type;

export interface InlineAlertOptions<M> {
  // One status from the shared console vocabulary; the badge spells it.
  readonly kind: StatusKind;
  // The caller's whole sentence: what is degraded and what the reader
  // loses because of it.
  readonly reason: string;
  readonly role?: InlineAlertRole | undefined;
  // The dismissal the page handles; absent in a specimen that only shows
  // the shape.
  readonly onDismiss?: M | undefined;
}

export interface BannerAction<M> {
  readonly label: string;
  // The message the action sends; absent in a gallery specimen, which
  // shows the shape without running a page.
  readonly onClick?: M | undefined;
}

export interface BannerOptions<M> extends InlineAlertOptions<M> {
  // A banner carries at most one action — the one thing the reader can do
  // about the degraded source — and composes the landed Button for it.
  readonly action?: BannerAction<M> | undefined;
}

const dismiss = <M>(h: Html.H<M>, onDismiss: M | undefined) =>
  onDismiss === undefined
    ? null
    : Button(h, {
        label: "Dismiss",
        onClick: onDismiss,
        size: "sm",
        variant: "ghost",
      });

export const InlineAlert = <M>(h: Html.H<M>, options: InlineAlertOptions<M>) =>
  h.div
    .attrs({
      "data-status": options.kind,
      role: options.role ?? "status",
    })
    .class("inline-alert")
    .children(
      StatusBadge(h, options.kind),
      h.span.class("inline-alert-reason").children(options.reason),
      dismiss(h, options.onDismiss)
    );

export const Banner = <M>(h: Html.H<M>, options: BannerOptions<M>) =>
  h.div
    .attrs({
      "data-status": options.kind,
      role: options.role ?? "status",
    })
    .class("banner")
    .children(
      StatusBadge(h, options.kind),
      h.span.class("banner-reason").children(options.reason),
      options.action === undefined
        ? null
        : Button(h, {
            label: options.action.label,
            onClick: options.action.onClick,
            size: "sm",
            variant: "secondary",
          }),
      dismiss(h, options.onDismiss)
    );
