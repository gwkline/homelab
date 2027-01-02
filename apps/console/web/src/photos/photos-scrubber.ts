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
            const window = node.ownerDocument.defaultView;
            let frame = 0;
            let pending: string | undefined;
            let sent: string | undefined;
            const cancelFrame = () => {
              window?.cancelAnimationFrame(frame);
              frame = 0;
            };
            const picker = node
              .closest(".photos-archive")
              ?.querySelector<HTMLSelectElement>(".photos-scrubber-select");
            const choose = (event: PointerEvent) => {
              const rect = node.getBoundingClientRect();
              const offset = (event.clientY - rect.top) / rect.height;
              const trackEnd = 1;
              const fraction = Math.max(0, Math.min(trackEnd, offset));
              node.style.setProperty("--preview", percent(fraction, 1));
              const key = args.points.findLast(
                ({ top }) => top <= fraction * args.total
              )?.key;
              if (key && picker) {
                picker.value = key;
              }
              return { end: fraction === 1, key };
            };
            const move = (event: PointerEvent) => {
              ({ key: pending } = choose(event));
              if (frame === 0 && window) {
                frame = window.requestAnimationFrame(() => {
                  frame = 0;
                  if (pending && sent !== pending) {
                    sent = pending;
                    Queue.offerUnsafe(
                      queue,
                      Message.Scrubbed({ jump: pending })
                    );
                  }
                });
              }
            };
            node.addEventListener(
              "pointerdown",
              (event) => {
                if (event.isPrimary && event.button === 0) {
                  node.setPointerCapture(event.pointerId);
                  node.focus({ preventScroll: true });
                  move(event);
                }
              },
              opts
            );
            node.addEventListener(
              "pointermove",
              (event) => {
                if (node.hasPointerCapture(event.pointerId)) {
                  move(event);
                }
              },
              opts
            );
            node.addEventListener(
              "pointerup",
              (event) => {
                if (node.hasPointerCapture(event.pointerId)) {
                  const { end, key } = choose(event);
                  cancelFrame();
                  sent = undefined;
                  if (key) {
                    Queue.offerUnsafe(queue, jumpTo(key, args.zoom, end));
                  }
                }
              },
              opts
            );
            node.addEventListener(
              "lostpointercapture",
              () => {
                cancelFrame();
                if (sent !== undefined) {
                  sent = undefined;
                  Queue.offerUnsafe(queue, Message.Scrubbed({ jump: null }));
                }
                node.style.removeProperty("--preview");
                if (picker) {
                  picker.value =
                    node
                      .closest(".photos-archive")
                      ?.querySelector<HTMLElement>(".photos-archive-scroll")
                      ?.dataset.activeMonth ?? "";
                }
              },
              opts
            );
            return () => {
              cancelFrame();
              stop.abort();
            };
          }),
          (dispose) => Effect.sync(dispose)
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

const keyboardIndex = (
  key: string,
  index: number,
  last: number,
  page: number
) => {
  switch (key) {
    case "ArrowDown":
    case "ArrowRight": {
      return Math.min(index + 1, last);
    }
    case "ArrowUp":
    case "ArrowLeft": {
      return Math.max(index - 1, 0);
    }
    case "PageDown": {
      return Math.min(index + page, last);
    }
    case "PageUp": {
      return Math.max(index - page, 0);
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
              blocks.length - 1,
              zoom === "years" ? 1 : 12
            );
            const target = index === null ? undefined : blocks[index];
            return target ? jumpTo(target.key, zoom, key === "End") : undefined;
          },
          { preventDefault: true }
        )
    )
  );
};

export const DatePicker = (
  h: Html.H<typeof Message.Type>,
  blocks: readonly ArchiveBlock[],
  active: ArchiveBlock | undefined,
  zoom: ZoomLevel
) =>
  !active || blocks.length < 2
    ? null
    : h.select
        .class("photos-scrubber-select")
        .attrs({ "aria-label": "Go to month or year" })
        .value(active.key)
        .on("change", ({ value }) => jumpTo(value, zoom))
        .children(
          blocks.map(({ key }) =>
            h.option.key(key).attrs({ value: key }).children(dateLabel(key))
          )
        );
