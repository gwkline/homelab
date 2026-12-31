import { DateTime, Effect, Option, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { ArchiveBlock } from "./photos-archive.ts";
import { ZoomLevel } from "./photos-layout.ts";
import { Message } from "./photos-message.ts";

const monthFormat = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  timeZone: "UTC",
  year: "numeric",
});

export const monthLabel = (key: string) =>
  Option.match(DateTime.make(key), {
    onNone: () => key,
    onSome: (date) => monthFormat.format(DateTime.toEpochMillis(date)),
  });

export const jumpTo = (key: string, zoom: ZoomLevel, end = false) =>
  Message.Zoomed({ end, focus: { id: null, y: 0 }, jump: key, zoom });

const percent = (value: number, total: number) =>
  `${(100 * value) / (total || 1)}%`;
const dateLabel = (key: string) => (key.length === 4 ? key : monthLabel(key));

const ScrubPoints = Schema.Array(
  Schema.Struct({ key: Schema.String, top: Schema.Finite })
);
const Rail = Mount.makeStream(
  "PhotoDateRail",
  { args: { points: ScrubPoints, total: Schema.Finite, zoom: ZoomLevel } },
  (node: HTMLElement, initial, changes) =>
    Stream.callback<typeof Message.Type>((queue) =>
      Effect.gen(function* () {
        let args = initial;
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const stop = new AbortController();
            const opts = { signal: stop.signal };
            const pill = node.parentElement?.previousElementSibling;
            const choose = (event: PointerEvent) => {
              const rect = node.getBoundingClientRect();
              const offset = (event.clientY - rect.top) / rect.height;
              const trackEnd = 1;
              const fraction = Math.max(0, Math.min(trackEnd, offset));
              node.style.setProperty("--preview", percent(fraction, 1));
              const key = args.points.findLast(
                ({ top }) => top <= fraction * args.total
              )?.key;
              if (key && pill) {
                pill.textContent = dateLabel(key);
              }
              return { end: fraction === 1, key };
            };
            node.addEventListener(
              "pointerdown",
              (event) => {
                if (event.isPrimary && event.button === 0) {
                  node.setPointerCapture(event.pointerId);
                  node.focus({ preventScroll: true });
                  choose(event);
                }
              },
              opts
            );
            node.addEventListener(
              "pointermove",
              (event) => {
                if (node.hasPointerCapture(event.pointerId)) {
                  choose(event);
                }
              },
              opts
            );
            node.addEventListener(
              "pointerup",
              (event) => {
                if (node.hasPointerCapture(event.pointerId)) {
                  const { end, key } = choose(event);
                  if (key) {
                    Queue.offerUnsafe(queue, jumpTo(key, args.zoom, end));
                  }
                }
              },
              opts
            );
            node.addEventListener(
              "lostpointercapture",
              () => node.style.removeProperty("--preview"),
              opts
            );
            return stop;
          }),
          (stop) => Effect.sync(() => stop.abort())
        );
        yield* changes.pipe(
          Stream.runForEach((next) =>
            Effect.sync(() => {
              args = next;
            })
          ),
          Effect.forkScoped
        );
      })
    )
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
  const currentIndex = blocks.indexOf(active);
  const position =
    currentIndex === blocks.length - 1 ? "100%" : percent(active.top, total);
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
      h.div
        .class("photos-scrubber-rail")
        .attrs({
          "aria-label": "Jump to date",
          "aria-orientation": "vertical",
          "aria-valuemax": String(blocks.length - 1),
          "aria-valuemin": "0",
          "aria-valuenow": String(currentIndex),
          "aria-valuetext": dateLabel(active.key),
          role: "slider",
          tabindex: "0",
        })
        .style({ "--position": position })
        .onMount(
          Rail({
            points: blocks.map(({ key, top }) => ({ key, top })),
            total,
            zoom,
          })
        )
        .on(
          "keydown",
          ({ key }) => {
            const index = keyboardIndex(
              key,
              blocks.indexOf(active),
              blocks.length - 1
            );
            const target = index === null ? undefined : blocks[index];
            return target ? jumpTo(target.key, zoom, key === "End") : undefined;
          },
          { preventDefault: true }
        )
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
