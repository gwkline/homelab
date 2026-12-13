// The Button primitive: a real <button>, never a div. Variants pick a
// fill from the semantic tokens the contrast test already covers
// (accent, surface, danger), and sizes ride the spacing and type scales,
// so a new colour is a token decision rather than a component edit.
// Loading is busy, not disabled: the label stays, aria-busy says why the
// button will not act yet, and no click handler is attached, so pointer
// activation is blocked without claiming the control is permanently
// unavailable.
import type { Html } from "effect/ui/html";

import type { IconName } from "../icon/icon.ts";
import { Icon } from "../icon/icon.ts";

// The vocabulary the gallery enumerates. The class name is the token
// vocabulary's spelling, so these arrays are the single list of variants
// and sizes the component and its gallery share.
export const buttonVariants = [
  "primary",
  "secondary",
  "ghost",
  "danger",
] as const;
export type ButtonVariant = (typeof buttonVariants)[number];

export const buttonSizes = ["sm", "md", "lg"] as const;
export type ButtonSize = (typeof buttonSizes)[number];

export interface ButtonOptions<M> {
  readonly disabled?: boolean | undefined;
  // Decorative: the label is what the button is called, so the icon
  // carries no meaning of its own.
  readonly icon?: IconName | undefined;
  readonly label: string;
  readonly loading?: boolean | undefined;
  readonly onClick?: M | undefined;
  readonly size?: ButtonSize | undefined;
  readonly type?: "button" | "reset" | "submit" | undefined;
  readonly variant?: ButtonVariant | undefined;
}

export const Button = <M>(h: Html.H<M>, options: ButtonOptions<M>) => {
  const variant = options.variant ?? "secondary";
  const size = options.size ?? "md";
  const loading = options.loading === true;
  const disabled = options.disabled === true;
  // A busy control does not act, but it is not disabled either: the
  // caller will make it act again when the work finishes.
  const blocked = loading || disabled;

  const base = h.button
    .attrs({
      "aria-busy": loading ? "true" : undefined,
      type: options.type ?? "button",
    })
    .class(
      "button",
      `button-${variant}`,
      `button-${size}`,
      loading && "button-loading"
    )
    .disabled(disabled);

  const interactive =
    options.onClick !== undefined && !blocked
      ? base.on("click", options.onClick)
      : base;

  return interactive.children(
    loading ? h.span.attr("aria-hidden", "true").class("button-spinner") : null,
    !loading && options.icon !== undefined
      ? Icon(h, { name: options.icon })
      : null,
    options.label
  );
};
