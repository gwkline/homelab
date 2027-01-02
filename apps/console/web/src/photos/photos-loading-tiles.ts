import type { Html } from "effect/ui/html";

import type { ArchiveBlock, ArchiveState } from "./photos-archive.ts";
import {
  bucketPadding,
  headingHeight,
  rowGap,
  interpolatedHeight,
} from "./photos-layout.ts";
import type { Message } from "./photos-message.ts";

type H = Html.H<typeof Message.Type>;
const size = (value: number) => `${value}px`;
const averageRatio = 4 / 3;
const minimumColumns = 1;

export const LoadingTiles = (
  h: H,
  block: ArchiveBlock,
  state: ArchiveState,
  start: number,
  end: number
) => {
  if (block.count === 0 || state.entries[block.key]?.unavailable) {
    return null;
  }
  const height = interpolatedHeight(
    state.viewport.width,
    state.zoom,
    state.zoomOffset
  );
  const pitch = height + rowGap;
  const first = Math.max(
    0,
    Math.floor((start - block.top - headingHeight) / pitch)
  );
  const last = Math.min(
    Math.floor((block.height - headingHeight - bucketPadding + rowGap) / pitch),
    Math.ceil((end - block.top - headingHeight) / pitch)
  );
  const columns = Math.max(
    minimumColumns,
    Math.round(state.viewport.width / (height * averageRatio + rowGap))
  );
  return h.div.attrs({ "aria-hidden": "true" }).children(
    Array.from({ length: Math.max(0, last - first) }, (_, index) => {
      const row = first + index;
      return h.div
        .key(String(row))
        .class("photos-positioned-row", "photos-loading-row")
        .style({
          gap: size(rowGap),
          height: size(height),
          top: size(headingHeight + row * pitch),
        })
        .children(
          Array.from({ length: columns }, (_cell, column) =>
            h.span.key(String(column))
          )
        );
    })
  );
};
