import type { Html } from "effect/ui/html";

import type { ArchiveState } from "./photos-archive.ts";
import { levels, stepZoom } from "./photos-layout.ts";
import type { ZoomLevel } from "./photos-layout.ts";
import { Message } from "./photos-message.ts";
import { countLabel } from "./photos-period-card.ts";

type H = Html.H<typeof Message.Type>;
const title = (level: ZoomLevel) =>
  level.charAt(0).toUpperCase() + level.slice(1);

export const ZoomControls = (h: H, state: ArchiveState, total: number) => {
  const zoomTo = (zoom: ZoomLevel) =>
    Message.Zoomed({
      focus: { id: null, y: state.viewport.height / 2 },
      jump: null,
      zoom,
    });
  return h.div.class("photos-zoom-controls").children(
    h.span.class("photos-archive-count").children(countLabel(total)),
    h.div
      .class("photos-zoom-buttons")
      .attrs({ "aria-label": "Timeline zoom", role: "group" })
      .children(
        // ui-button: this toggle group has a persistent selected level
        h.button
          .class("button", "button-ghost", "button-sm")
          .attrs({
            "aria-label": "Zoom out",
            ...(state.zoom === "years" ? { disabled: "" } : {}),
            type: "button",
          })
          .on("click", zoomTo(stepZoom(state.zoom, -1)))
          .children("−"),
        levels.map((level) =>
          // ui-button: the pressed state identifies the selected zoom level
          h.button
            .key(level)
            .class("button", "button-ghost", "button-sm")
            .attrs({
              "aria-pressed": state.zoom === level ? "true" : "false",
              type: "button",
            })
            .on("click", zoomTo(level))
            .children(title(level))
        ),
        // ui-button: the glyph is named independently for assistive technology
        h.button
          .class("button", "button-ghost", "button-sm")
          .attrs({
            "aria-label": "Zoom in",
            ...(state.zoom === "dense" ? { disabled: "" } : {}),
            type: "button",
          })
          .on("click", zoomTo(stepZoom(state.zoom, 1)))
          .children("+")
      )
  );
};
