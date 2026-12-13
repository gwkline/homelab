// The EmptyState primitive: a status region that says why it is empty and
// offers the one way out when the caller has one. The reason is always the
// caller's full sentence — never a bare "No data" — because the reader needs
// to know what is missing, not just that something is. The icon is
// decorative so the sentence remains the announcement, and the action
// composes the landed Button rather than hand-rolling a second control.
import type { Html } from "effect/ui/html";

import { Button } from "../button/index.ts";
import type { IconName } from "../icon/icon.ts";
import { Icon } from "../icon/icon.ts";

export interface EmptyStateAction<M> {
  readonly label: string;
  // The message the action sends; absent in a gallery specimen, which
  // shows the shape without running a page.
  readonly onClick?: M | undefined;
}

export interface EmptyStateOptions<M> {
  readonly action?: EmptyStateAction<M> | undefined;
  readonly icon: IconName;
  readonly reason: string;
}

export const EmptyState = <M>(h: Html.H<M>, options: EmptyStateOptions<M>) =>
  h.div
    .attrs({ role: "status" })
    .class("empty-state")
    .children(
      Icon(h, { name: options.icon }),
      h.p.class("empty-state-reason").children(options.reason),
      options.action === undefined
        ? null
        : Button(h, {
            label: options.action.label,
            onClick: options.action.onClick,
          })
    );
