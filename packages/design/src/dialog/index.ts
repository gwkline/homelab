// Dialog and ConfirmDialog: the kit draws the modal layer and traps focus,
// so this file supplies only the structure, the words and the messages the
// page owns. A close is always a request — Escape, Cancel and the browser's
// own dismissals arrive as a typed reason, and the page decides whether the
// dialog actually closes. A destructive confirmation adds the cost of typing
// the name it is about; until that exact text matches, the action stays
// disabled and the reason is spelled out instead of silently refused.
import { Schema } from "effect";
import type { Html } from "effect/ui/html";
import type { DialogDismissReason } from "effect/ui/kit";
import { Dialog as KitDialog } from "effect/ui/kit";
import type { Input } from "effect/ui/View";

import { Button } from "../button/index.ts";
import type { ButtonVariant } from "../button/index.ts";
import { TextField } from "../textfield/index.ts";

import "./dialog.css";

// Every way the kit can ask a dialog to close, plus this primitive's own
// Cancel action. The vocabulary is public so a page can switch on the reason
// rather than guessing at a bare string.
export const dialogCloseReasons = [
  "escape-key",
  "cancel-press",
  "outside-press",
  "close-press",
  "trigger-press",
  "focus-out",
  "close-watcher",
] as const;

export const DialogCloseReason = Schema.Literals(dialogCloseReasons);
export type DialogCloseReason = typeof DialogCloseReason.Type;

export interface DialogAction<M> {
  readonly label: string;
  readonly onClick?: M | undefined;
  readonly variant?: ButtonVariant | undefined;
  readonly disabled?: boolean | undefined;
}

export interface DialogOptions<M> {
  readonly open: boolean;
  readonly title: string;
  readonly description?: string | undefined;
  // The caller's body: the dialog imposes the structure around it, never
  // the content inside it.
  readonly children?: Input<M> | undefined;
  // Absent when the dialog only asks for a decision, as the gallery's plain
  // specimen does.
  readonly action?: DialogAction<M> | undefined;
  readonly cancelLabel?: string | undefined;
  // A request, not a change: the caller's update decides whether the dialog
  // closes.
  readonly onClose?: ((reason: DialogCloseReason) => M | undefined) | undefined;
  // The gallery shows two specimens at once, which a top-layer modal cannot;
  // a page leaves this out so the kit's modal focus trap holds.
  readonly topLayer?: boolean | undefined;
}

const closeReason = (reason: DialogDismissReason): DialogCloseReason => reason;

// The kit wants a handler for every event it can emit; this primitive has
// nothing to say about an open or a settled transition.
const ignore = (): undefined => {
  // Nothing to report for an open or settled transition.
};

export const Dialog = <M>(h: Html.H<M>, options: DialogOptions<M>) => {
  const topLayer = options.topLayer !== false;
  const cancelLabel = options.cancelLabel ?? "Cancel";
  const { action } = options;

  return KitDialog(h, {
    onEmit: {
      RequestedClose: ({ reason }) => options.onClose?.(closeReason(reason)),
      RequestedOpen: ignore,
      Settled: ignore,
    },
    props: {
      open: options.open,
      topLayer: options.topLayer,
    },
    view: (dialog) =>
      h.div.class("dialog-host").children(
        dialog
          .portal(
            h.div.class(
              topLayer
                ? "dialog-portal"
                : "dialog-portal dialog-portal-in-place"
            )
          )
          ?.children(
            dialog.backdrop(h.div.class("dialog-backdrop")),
            dialog.viewport(h.div.class("dialog-viewport")).children(
              dialog.popup(h.div.class("dialog")).children(
                dialog
                  .title(h.h2.class("dialog-title"))
                  .children(options.title),
                options.description === undefined
                  ? null
                  : dialog
                      .description(h.p.class("dialog-description"))
                      .children(options.description),
                options.children === undefined
                  ? null
                  : h.div.class("dialog-body").children(options.children),
                h.div.class("dialog-actions").children(
                  Button(h, {
                    label: cancelLabel,
                    onClick: options.onClose?.("cancel-press"),
                    variant: "ghost",
                  }),
                  action === undefined
                    ? null
                    : Button(h, {
                        disabled: action.disabled,
                        label: action.label,
                        onClick: action.onClick,
                        variant: action.variant ?? "primary",
                      })
                )
              )
            )
          )
      ),
  });
};

export interface ConfirmDialogOptions<M> {
  readonly open: boolean;
  // What is being confirmed: the copy names it and a destructive action
  // requires it verbatim.
  readonly name: string;
  readonly title: string;
  readonly description?: string | undefined;
  // A destructive action costs the typed name; an ordinary confirmation
  // needs only a press.
  readonly destructive?: boolean | undefined;
  // The caller owns the typed text, so closing and reopening can reset it.
  readonly typed?: string | undefined;
  readonly onTyped?: ((value: string) => M | undefined) | undefined;
  readonly fieldId: string;
  readonly confirmDisabled?: boolean | undefined;
  readonly confirmLabel?: string | undefined;
  readonly cancelLabel?: string | undefined;
  readonly children?: Input<M> | undefined;
  readonly onConfirm?: M | undefined;
  readonly onClose?: ((reason: DialogCloseReason) => M | undefined) | undefined;
  readonly topLayer?: boolean | undefined;
}

export const ConfirmDialog = <M>(
  h: Html.H<M>,
  options: ConfirmDialogOptions<M>
) => {
  const destructive = options.destructive === true;
  const typed = options.typed ?? "";
  const matches = typed === options.name;
  const mismatch = destructive && typed !== "" && !matches;
  const confirmLabel = options.confirmLabel ?? "Confirm";
  const field = destructive
    ? TextField(h, {
        error: mismatch ? `That does not match "${options.name}".` : undefined,
        id: options.fieldId,
        label: `Type ${options.name} to confirm`,
        onUpdate: options.onTyped,
        value: typed,
      })
    : null;

  return Dialog(h, {
    action: {
      disabled: options.confirmDisabled === true || (destructive && !matches),
      label: confirmLabel,
      onClick: options.onConfirm,
      variant: destructive ? "danger" : "primary",
    },
    cancelLabel: options.cancelLabel,
    children: h.div
      .class("dialog-confirm-body")
      .children(options.children, field),
    description: options.description,
    onClose: options.onClose,
    open: options.open,
    title: options.title,
    topLayer: options.topLayer,
  });
};
