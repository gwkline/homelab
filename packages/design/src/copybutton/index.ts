// CopyButton copies one caller-supplied value through the browser clipboard
// and renames itself to say what happened: "Copied" until the next press (or
// the state a caller seeds), "Copy failed" when the write rejects. The
// confirmation is the name plus a checkmark icon, never colour alone, and the
// base name is always "Copy <what>". It composes the Button primitive so the
// fill, size and focus ring stay the panel's; the clipboard write is the only
// environment call, and secrets are the caller's concern because this is a
// display primitive.
import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button } from "../button/index.ts";
import type { IconName } from "../icon/icon.ts";
import { IconButton } from "../iconbutton/index.ts";

export const copyStatuses = ["idle", "copied", "failed"] as const;
export type CopyStatus = (typeof copyStatuses)[number];

export const CopyButtonMessage = UiSchema.TaggedEnum({
  CopyFailed: {},
  CopySucceeded: {},
  PressedCopy: {},
});

// The write runs as the Command body starts, inside the click listener, so
// the clipboard still has the user activation it needs; the body's first wait
// is the promise the clipboard returns. The failure needs only to reach the
// message below, so the error is a local literal rather than a public type.
const clipboardWriteFailed = "clipboard-write-failed";

const CopyText = Command.make(
  "CopyText",
  { args: { value: Schema.String } },
  ({ value }) =>
    Effect.tryPromise({
      catch: () => clipboardWriteFailed,
      try: () => navigator.clipboard.writeText(value),
    }).pipe(
      Effect.match({
        onFailure: () => CopyButtonMessage.CopyFailed(),
        onSuccess: () => CopyButtonMessage.CopySucceeded(),
      })
    )
);

export const CopyButtonProps = Schema.Struct({
  iconOnly: Schema.optional(Schema.Boolean),
  // A gallery or story seeds the state it wants to show; clicks own it after
  // mount, and the next press resets it.
  initialStatus: Schema.optional(Schema.Literals(copyStatuses)),
  // What the value is: the base accessible name reads "Copy <label>".
  label: Schema.String,
  value: Schema.String,
});
export type CopyButtonProps = typeof CopyButtonProps.Type;

export const CopyButton = Html.component({
  message: CopyButtonMessage,
  model: Schema.Literals(copyStatuses),
  name: "CopyButton",
  props: CopyButtonProps,
}).make({
  init: ($) => $.props.initialStatus ?? "idle",
  update: {
    CopyFailed: () => "failed",
    CopySucceeded: () => "copied",
    PressedCopy: ($) =>
      $.set("idle").run(CopyText.make({ value: $.props.value })),
  },
  view: (h, status) => {
    const state: Record<
      CopyStatus,
      { readonly icon: IconName | undefined; readonly label: string }
    > = {
      copied: { icon: "check", label: "Copied" },
      failed: { icon: "triangleAlert", label: "Copy failed" },
      idle: { icon: undefined, label: `Copy ${h.props.label}` },
    };
    const control =
      h.props.iconOnly === true
        ? (() => {
            const { label } = state[status];
            return IconButton(h, {
              key: "copy",
              onEmit: { Pressed: () => CopyButtonMessage.PressedCopy() },
              props: {
                icon: state[status].icon ?? "copy",
                label,
                tooltip: label,
              },
            });
          })()
        : Button(h, {
            icon: state[status].icon,
            label: state[status].label,
            onClick: CopyButtonMessage.PressedCopy(),
            size: "sm",
            variant: "ghost",
          });
    return h.span.attr("aria-live", "polite").children(control);
  },
});

export interface CopyableValueOptions {
  readonly key?: string | undefined;
  readonly props: CopyButtonProps;
}

// The value stays readable data with the control beside it; the pair is one
// unit, so callers place it without re-deriving the spacing or the label.
export const CopyableValue = <M>(h: Html.H<M>, options: CopyableValueOptions) =>
  h.span.class("copyable-value").children(
    h.code.class("copyable-value-text").children(options.props.value),
    CopyButton(h, {
      key: options.key ?? "copy",
      props: options.props,
    })
  );
