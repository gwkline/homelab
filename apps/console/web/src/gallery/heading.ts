import type { Html } from "effect/ui/html";

export const GalleryHeading = <M>(h: Html.H<M>, label: string) =>
  h.div
    .class("panel-header")
    .children(h.h2.class("panel-title").children(label));
