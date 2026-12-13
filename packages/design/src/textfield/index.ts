// A text field is a named control, never a placeholder doing the label's
// job: the visible label points at the input with `for`/`id`, and an error
// points at it with `aria-describedby` while marking it `aria-invalid`.
// SearchField composes the same field with a leading icon, an optional
// shortcut hint, and a clear button whose only job is to send the caller's
// clear message — the model decides the value, the DOM never does.
import type { Html } from "effect/ui/html";
import { Input } from "effect/ui/kit";
import type { Input as Slot } from "effect/ui/View";

import { Icon } from "../icon/icon.ts";

import "./textfield.css";

export interface TextFieldOptions<M> {
  // The caller owns the id: it is the label's `for` and the input's `id`.
  readonly hideLabel?: boolean | undefined;
  readonly id: string;
  readonly label: string;
  readonly value: string;
  // Absent for a display-only field, such as the gallery's specimens.
  readonly onUpdate?: ((value: string) => M | undefined) | undefined;
  readonly disabled?: boolean | undefined;
  // Present means invalid: the message is rendered and described.
  readonly error?: string | undefined;
  readonly placeholder?: string | undefined;
  // The slots let SearchField put the icon and the clear button inside the
  // same bordered control as the input.
  readonly leading?: Slot<M> | undefined;
  readonly trailing?: Slot<M> | undefined;
}

export interface SearchFieldOptions<M> extends Omit<
  TextFieldOptions<M>,
  "leading" | "trailing"
> {
  // A real binding the caller installs; the field only renders the hint.
  readonly shortcut?: string | undefined;
  readonly onClear?: (() => M | undefined) | undefined;
}

const errorId = (id: string): string => `${id}-error`;

export const TextField = <M>(h: Html.H<M>, options: TextFieldOptions<M>) => {
  const disabled = options.disabled === true;
  const invalid = options.error !== undefined;
  const onUpdate = disabled ? undefined : options.onUpdate;
  return h.div
    .attrs({
      "data-disabled": disabled ? "" : undefined,
      "data-invalid": invalid ? "" : undefined,
    })
    .class("field")
    .children(
      h.label
        .attr("for", options.id)
        .class(
          "field-label",
          ...(options.hideLabel === true ? ["sr-only"] : [])
        )
        .children(options.label),
      h.div.class("field-control").children(
        options.leading,
        Input(h, {
          onUpdate:
            onUpdate === undefined ? undefined : ({ value }) => onUpdate(value),
          props: { disabled, value: options.value },
        })
          .attrs({
            "aria-describedby": invalid ? errorId(options.id) : undefined,
            "aria-invalid": invalid ? "true" : undefined,
            id: options.id,
            placeholder: options.placeholder,
            type: "text",
          })
          .class("field-input"),
        options.trailing
      ),
      invalid
        ? h.p
            .attrs({ id: errorId(options.id), role: "alert" })
            .class("field-error")
            .children(options.error)
        : null
    );
};

export const SearchField = <M>(
  h: Html.H<M>,
  options: SearchFieldOptions<M>
) => {
  const disabled = options.disabled === true;
  const onClear = disabled ? undefined : options.onClear;
  const clear =
    options.value === ""
      ? null
      : h.button
          .attrs({ "aria-label": "Clear search", type: "button" })
          .class("field-clear")
          .disabled(disabled)
          .on("click", () => onClear?.())
          .children(Icon(h, { name: "x" }));
  const shortcut =
    options.shortcut === undefined
      ? null
      : h.kbd.class("field-shortcut").children(options.shortcut);
  return h.search.class("search-field").children(
    TextField(h, {
      disabled: options.disabled,
      error: options.error,
      hideLabel: options.hideLabel,
      id: options.id,
      label: options.label,
      leading: Icon(h, { name: "search" }),
      onUpdate: options.onUpdate,
      placeholder: options.placeholder,
      trailing:
        clear === null && shortcut === null
          ? undefined
          : h.span.class("field-trailing").children(shortcut, clear),
      value: options.value,
    })
  );
};
