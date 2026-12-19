// rule: ui-field
export const view = (h) =>
  h.select.attrs({ "aria-label": "Time" }).value(range).on("change", onChange);
