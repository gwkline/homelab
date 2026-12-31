import { DateTime, Effect, Option, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import { blockAt } from "./photos-archive.ts";
import type { ArchiveBlock } from "./photos-archive.ts";
import type { ZoomLevel } from "./photos-layout.ts";
import { Message } from "./photos-message.ts";

export const monthLabel = (key: string) =>
  Option.match(DateTime.make(key), {
    onNone: () => key,
    onSome: (date) =>
      DateTime.formatUtc(date, {
        locale: "en-GB",
        month: "long",
        year: "numeric",
      }),
  });

export const jumpTo = (key: string, zoom: ZoomLevel) =>
  Message.Zoomed({ focus: { id: null, y: 0 }, jump: key, zoom });

const percent = (value: number, total: number) =>
  `${(100 * value) / (total || 1)}%`;
const dateLabel = (key: string) => (key.length === 4 ? key : monthLabel(key));

const followDate = Mount.make(
  "FollowPhotoDate",
  { args: { value: Schema.String } },
  (node: HTMLInputElement, initial, changes) => {
    const set = ({ value }: { readonly value: string }) =>
      Effect.sync(() => {
        node.value = value;
      });
    return set(initial).pipe(
      Effect.andThen(Stream.runForEach(changes, set)),
      Effect.as(Component.noop)
    );
  }
);

const keyboardIndex = (key: string, index: number, last: number) => {
  switch (key) {
    case "ArrowDown":
    case "ArrowRight": {
      return Math.min(index + 1, last);
    }
    case "ArrowUp":
    case "ArrowLeft": {
      return Math.max(index - 1, 0);
    }
    case "Home": {
      return 0;
    }
    case "End": {
      return last;
    }
    default: {
      return null;
    }
  }
};

export const Scrubber = (
  h: Html.H<typeof Message.Type>,
  blocks: readonly ArchiveBlock[],
  total: number,
  active: ArchiveBlock | undefined,
  zoom: ZoomLevel
) => {
  if (active === undefined || blocks.length < 2) {
    return null;
  }
  const position = String(Math.round(active.top));
  const years = [...Map.groupBy(blocks, ({ key }) => key.slice(0, 4))];
  return h.div.class("photos-scrubber").children(
    h.output
      .class("photos-scrubber-date")
      .attrs({ "aria-hidden": "true" })
      .children(dateLabel(active.key)),
    h.div.class("photos-scrubber-track").children(
      years.map(([year, months]) =>
        h.span
          .key(year)
          .class("photos-scrubber-tick")
          .attrs({ "aria-hidden": "true" })
          .style({ top: percent(months[0]?.top ?? 0, total) })
          .children(year)
      ),
      // ui-field: the labelled range provides reversible keyboard and pointer scrubbing
      h.input
        .class("photos-scrubber-range")
        .attrs({
          "aria-label": "Jump to date",
          "aria-valuetext": dateLabel(active.key),
          max: String(Math.round(total - 1) || 1),
          min: "0",
          step: "1",
          type: "range",
          value: position,
        })
        .onMount(followDate({ value: position }))
        .on(
          "keydown",
          ({ key }) => {
            const index = keyboardIndex(
              key,
              blocks.indexOf(active),
              blocks.length - 1
            );
            const target = index === null ? undefined : blocks[index];
            return target ? jumpTo(target.key, zoom) : undefined;
          },
          { preventDefault: true }
        )
        .on("change", ({ value }) => {
          const block = blockAt(blocks, Number(value));
          return jumpTo(block?.key ?? active.key, zoom);
        })
    ),
    h.select
      .class("photos-scrubber-select")
      .attrs({ "aria-label": "Go to month or year" })
      .value(active.key)
      .on("change", ({ value }) => jumpTo(value, zoom))
      .children(
        blocks.map(({ key }) =>
          h.option.key(key).attrs({ value: key }).children(dateLabel(key))
        )
      )
  );
};
