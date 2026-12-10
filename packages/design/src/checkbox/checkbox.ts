// A Checkbox is a real <input type="checkbox">: the browser owns the
// keyboard, the form submission and the checked truth. The label wraps
// the input so clicking the words toggles the box, and the wrapping
// element carries the visual state as classes. The consumer owns the
// value and stores what onToggle reports, so every change is one pass
// through the component's update path; the view only renders it.
import type { Html } from "effect/ui/html";

import { toggleClass } from "./state.ts";

export interface CheckboxProps {
  readonly checked: boolean;
  readonly disabled?: boolean | undefined;
  // A short explanation under the label; the label still names the box.
  readonly hint?: string | undefined;
  readonly label: string;
}

export interface CheckboxOptions<M> {
  // The message a change sends, from the value the user asked for. A
  // disabled box sends nothing: the browser gives it no change.
  readonly onToggle?:
    | ((event: { readonly checked: boolean }) => M | undefined)
    | undefined;
  readonly props: CheckboxProps;
}

export const Checkbox = <M>(h: Html.H<M>, options: CheckboxOptions<M>) => {
  const { onToggle, props } = options;
  const disabled = props.disabled === true;
  const input = h.input
    .attrs({
      // The native disabled reports the state; aria-disabled repeats it
      // for assistive tech that does not surface the attribute.
      "aria-disabled": disabled ? "true" : undefined,
      type: "checkbox",
    })
    .class("checkbox-input")
    .checked(props.checked)
    .disabled(disabled);
  return h.label
    .class(toggleClass("checkbox", props.checked, disabled))
    .children(
      onToggle === undefined || disabled
        ? input
        : input.on("change", ({ checked }) => onToggle({ checked })),
      h.span
        .class("checkbox-text")
        .children(
          h.span.class("checkbox-label").children(props.label),
          props.hint === undefined
            ? null
            : h.span.class("checkbox-hint").children(props.hint)
        )
    );
};
