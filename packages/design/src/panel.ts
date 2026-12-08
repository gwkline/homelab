import type { Html } from "effect/ui/html";

// The one container this design uses: a surface with a border. The caller
// chains attributes and children onto the returned builder.
export const Panel = <M>(h: Html.H<M>) => h.section.class("panel");

export const PanelHeader = <M>(h: Html.H<M>) => h.div.class("panel-header");

export const PanelTitle = <M>(h: Html.H<M>) => h.h2.class("panel-title");

export const PanelBody = <M>(h: Html.H<M>) => h.div.class("panel-body");
