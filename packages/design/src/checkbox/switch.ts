// A Switch is <input type="checkbox" role="switch">, so the browser has
// already supplied the toggle, the keyboard and the form value before we
// paint anything. The input is visually covered by the track and thumb,
// which read the same state the input carries; the wrapper's classes
// decide what the track shows, never the other way round.
import type { Html } from "effect/ui/html";

import { toggleClass } from "./state.ts";

export interface SwitchProps {
  readonly checked: boolean;
  readonly disabled?: boolean | undefined;
  readonly hint?: string | undefined;
  readonly label: string;
}

export interface SwitchOptions<M> {
  readonly onToggle?:
    | ((event: { readonly checked: boolean }) => M | undefined)
    | undefined;
  readonly props: SwitchProps;
}

export const Switch = <M>(h: Html.H<M>, options: SwitchOptions<M>) => {
  const { onToggle, props } = options;
  const disabled = props.disabled === true;
  const input = h.input
    .attrs({
      "aria-disabled": disabled ? "true" : undefined,
      role: "switch",
      type: "checkbox",
    })
    .class("switch-input")
    .checked(props.checked)
    .disabled(disabled);
  return h.label.class(toggleClass("switch", props.checked, disabled)).children(
    onToggle === undefined || disabled
      ? input
      : input.on("change", ({ checked }) => onToggle({ checked })),
    // The track and thumb are the switch's paint; the input above is
    // its meaning, and stays focusable underneath.
    h.span
      .attr("aria-hidden", "true")
      .class("switch-track")
      .children(h.span.class("switch-thumb")),
    h.span
      .class("switch-text")
      .children(
        h.span.class("switch-label").children(props.label),
        props.hint === undefined
          ? null
          : h.span.class("switch-hint").children(props.hint)
      )
  );
};
