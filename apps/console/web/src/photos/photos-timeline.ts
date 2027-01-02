import { mediaPath } from "@homelab/api/photos";
import type { BucketAsset, TimeBucket } from "@homelab/api/photos";
import { Button } from "@homelab/design/Button";
import { InlineAlert } from "@homelab/design/InlineAlert";
import type { Html } from "effect/ui/html";

import { hydrateMonth } from "./photo-archive-data.ts";
import { activeBlock, archiveLayout } from "./photos-archive.ts";
import type { ArchiveBlock, ArchiveState } from "./photos-archive.ts";
import { dayLabel, takenLabel } from "./photos-format.ts";
import { watchArchive } from "./photos-gestures.ts";
import { bucketPadding, inWindow, rowGap } from "./photos-layout.ts";
import type { JustifiedRow } from "./photos-layout.ts";
import { LoadingTiles } from "./photos-loading-tiles.ts";
import { Message } from "./photos-message.ts";
import { Card } from "./photos-period-card.ts";
import { DatePicker, monthLabel, Scrubber } from "./photos-scrubber.ts";
import { thumbhashUrl } from "./photos-thumbhash.ts";
import { ZoomControls } from "./photos-zoom-controls.ts";

type H = Html.H<typeof Message.Type>;
const size = (value: number) => `${value}px`;
const statusClearance = 44;
const maxOverscan = 240;
const maxLeadScreens = 3;
const leadSteps = 1.5;
const DayHeading = (h: H, day: string) =>
  // ui-heading: this day labels the immediately following photo rows
  h.h3.class("photos-day").children(dayLabel(day));

const PhotoRow = (
  h: H,
  row: JustifiedRow<BucketAsset>,
  key: string,
  indices: ReadonlyMap<string, number>
) =>
  h.div
    .class("photos-justified-row")
    .style({
      gap: size(rowGap),
      height: size(row.height),
    })
    .children(
      row.items.map((item, index) => {
        const placeholder = thumbhashUrl(item.thumbhash);
        return (
          // ui-button: the whole photograph is the control that opens it
          h.button
            .key(item.id)
            .class("button", "button-ghost", "button-sm", "photos-tile")
            .attrs({
              "aria-label": `${item.type === "video" ? "Video" : "Photo"}, ${takenLabel(item.takenAt)}${item.favorite ? ", favorite" : ""}`,
              "data-photo-id": item.id,
              type: "button",
            })
            .style({
              backgroundImage:
                placeholder === null ? "none" : `url(${placeholder})`,
              width: size(row.widths[index] ?? 0),
            })
            .on(
              "click",
              Message.OpenedBucketPhoto({
                asset: item,
                index: indices.get(item.id) ?? 0,
                timeBucket: key,
              })
            )
            .children(
              h.img.class("photos-image").attrs({
                alt: "",
                decoding: "async",
                loading: "lazy",
                src: mediaPath(item.id, "thumbnail"),
              }),
              item.type === "video"
                ? h.span.class("photos-flag").children("Video")
                : null,
              item.favorite
                ? h.span
                    .class("photos-flag", "photos-flag-favorite")
                    .attrs({ "aria-hidden": "true" })
                    .children("★")
                : null
            )
        );
      })
    );

const PendingMonth = (h: H, block: ArchiveBlock, state: ArchiveState) => {
  const entry = state.entries[block.key];
  if (entry?.unavailable) {
    return h.div.class("photos-bucket-status").children(
      InlineAlert(h, {
        kind: "warn",
        reason: "Photos from this month could not be loaded.",
      }),
      Button(h, {
        label: "Retry",
        onClick: Message.MonthRetried({ timeBucket: block.key }),
        variant: "secondary",
      })
    );
  }
  const status = h.p
    .key(String(entry?.retry ?? 0))
    .class("photos-bucket-status")
    .attrs({ role: "status" });
  return (
    state.scrubbing || state.viewerStep?.key === block.key
      ? status
      : status.onMount(
          hydrateMonth({
            retry: entry?.retry ?? 0,
            scope: state.scope,
            timeBucket: block.key,
          })
        )
  ).children("Loading photos…");
};

const blockView = (
  h: H,
  block: ArchiveBlock,
  state: ArchiveState,
  start: number,
  end: number,
  coverMonth: string
) => {
  const rows =
    block.month &&
    inWindow(block.month.rows, start - block.top, end - block.top);
  const windowTop = Math.max(0, state.viewport.top - block.top);
  return h.section
    .key(block.key)
    .class("photos-month")
    .attrs({
      "aria-label": block.key.length === 4 ? block.key : monthLabel(block.key),
      "data-month": block.key,
    })
    .style({ height: size(block.height), top: size(block.top) })
    .children(
      state.zoom === "years" || state.zoom === "months"
        ? Card(h, block, state, coverMonth)
        : h.div.children(
            // ui-heading: this month groups the dated rows in the archive
            h.h2.class("photos-month-label").children(monthLabel(block.key)),
            rows === null
              ? [
                  LoadingTiles(h, block, state, start, end),
                  h.div
                    .class("photos-month-pending")
                    .style({
                      top: size(
                        Math.min(
                          block.height - bucketPadding,
                          Math.max(statusClearance, windowTop + statusClearance)
                        )
                      ),
                    })
                    .children(PendingMonth(h, block, state)),
                ]
              : rows.map((positioned) =>
                  h.div
                    .key(
                      positioned.day ??
                        positioned.row?.items[0]?.id ??
                        String(positioned.top)
                    )
                    .class("photos-positioned-row")
                    .style({
                      height: size(positioned.height),
                      top: size(positioned.top),
                    })
                    .children(
                      positioned.day === null && positioned.row && block.month
                        ? PhotoRow(
                            h,
                            positioned.row,
                            block.key,
                            block.month.indices
                          )
                        : DayHeading(h, positioned.day ?? "")
                    )
                )
          )
    );
};

export const ArchiveTimeline = (
  h: H,
  buckets: readonly (typeof TimeBucket.Type)[],
  state: ArchiveState,
  viewer: boolean
) => {
  const { blocks, height } = archiveLayout(buckets, state);
  const { top: viewportTop, height: viewportHeight } = state.viewport;
  const overscan = Math.min(maxOverscan, viewportHeight / 3);
  const lead = Math.min(
    Math.abs(state.scrollDelta) * leadSteps,
    viewportHeight * maxLeadScreens
  );
  const overscanAbove = state.scrollDelta < 0 ? lead : 0;
  const leadAbove = state.atEnd ? viewportHeight * leadSteps : overscanAbove;
  const start = Math.max(0, viewportTop - overscan - leadAbove);
  const end =
    viewportTop +
    viewportHeight +
    overscan +
    (state.scrollDelta > 0 ? lead : 0);
  const visible = inWindow(blocks, start, end);
  const current = activeBlock(blocks, state);
  return h.div
    .key(state.scope)
    .class("photos-archive")
    .children(
      ZoomControls(
        h,
        state,
        buckets.reduce((sum, month) => sum + month.count, 0)
      ),
      DatePicker(h, blocks, current, state.zoom),
      h.div.class("photos-archive-workspace").children(
        h.div
          .class("photos-archive-scroll")
          .attrs({
            "aria-label": "Photo archive timeline",
            "data-active-month": current?.key ?? "",
            "data-at-end": String(state.atEnd),
            "data-viewer": String(viewer),
            "data-zoom": state.zoom,
            "data-zoom-offset": String(state.zoomOffset),
            role: "region",
            tabindex: "0",
          })
          .on("scroll", ({ top }) =>
            state.atEnd
              ? undefined
              : Message.ArchiveMoved({
                  atBottom: height - viewportHeight - top <= 1,
                  viewport: { ...state.viewport, top },
                })
          )
          .onMount(watchArchive({ scroll: state.scroll }))
          .children(
            h.div
              .class("photos-archive-sheet")
              .style({ height: size(height) })
              .children(
                visible.map((block) =>
                  blockView(
                    h,
                    block,
                    state,
                    start,
                    end,
                    block.key.length === 4
                      ? (buckets.find(
                          ({ count, timeBucket }) =>
                            count > 0 && timeBucket.startsWith(block.key)
                        )?.timeBucket ?? "")
                      : block.key
                  )
                )
              )
          ),
        Scrubber(h, blocks, height, current, state.zoom)
      )
    );
};
