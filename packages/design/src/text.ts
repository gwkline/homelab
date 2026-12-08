import type { Html } from "effect/ui/html";

// Numbers in the data family with tabular figures, so columns align.
export const Data = <M>(h: Html.H<M>, value: string | number) =>
  h.span.class("data").children(String(value));

// Secondary prose.
export const Muted = <M>(h: Html.H<M>, value: string) =>
  h.span.class("muted").children(value);
