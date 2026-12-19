// rule: ui-button
export const nested = (h) =>
  h.button
    .attrs({ type: "button" })
    .children(h.span.class("button", "button-sm", "button-ghost"));
