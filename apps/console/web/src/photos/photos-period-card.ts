import { mediaPath } from "@homelab/api/photos";
import type { Html } from "effect/ui/html";

import { hydrateMonth } from "./photo-archive-data.ts";
import type { ArchiveBlock, ArchiveState } from "./photos-archive.ts";
import type { Message } from "./photos-message.ts";
import { jumpTo, monthLabel } from "./photos-scrubber.ts";
import { thumbhashUrl } from "./photos-thumbhash.ts";

type H = Html.H<typeof Message.Type>;
const formatCount = new Intl.NumberFormat("en");
export const countLabel = (count: number) =>
  `${formatCount.format(count)} ${count === 1 ? "item" : "items"}`;

export const Card = (
  h: H,
  block: ArchiveBlock,
  state: ArchiveState,
  coverMonth: string
) =>
  // ui-button: each summary opens the corresponding period at the next level
  h.button
    .class("button", "button-secondary", "button-md", "photos-period")
    .attrs({ type: "button" })
    .on("click", jumpTo(block.key, state.zoom === "years" ? "months" : "days"))
    .children(
      Covers(h, state, coverMonth),
      h.span
        .class("photos-period-copy")
        .children(
          h.strong.children(
            state.zoom === "years" ? block.key : monthLabel(block.key)
          ),
          h.span.children(countLabel(block.count))
        )
    );

const Covers = (h: H, state: ArchiveState, key: string) => {
  const entry = state.entries[key];
  const mosaic = h.span
    .class("photos-period-covers")
    .attrs({ "aria-hidden": "true" });
  if (!entry && key) {
    return state.scrubbing
      ? mosaic.children()
      : mosaic
          .key(key)
          .onMount(
            hydrateMonth({ retry: 0, scope: state.scope, timeBucket: key })
          )
          .children();
  }
  return mosaic.children(
    entry?.items?.slice(0, 3).map((item) =>
      h.img
        .key(item.id)
        .attrs({
          alt: "",
          decoding: "async",
          loading: "lazy",
          src: mediaPath(item.id, "thumbnail"),
        })
        .style({
          backgroundImage: `url(${thumbhashUrl(item.thumbhash) ?? ""})`,
        })
    ) ?? []
  );
};
