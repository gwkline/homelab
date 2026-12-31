import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

import { defaultZoom, levels } from "./photos-layout.ts";
import type { ZoomLevel } from "./photos-layout.ts";
import { Message } from "./photos-message.ts";
import { zoomMotion } from "./photos-zoom-motion.ts";
import type { Preview } from "./photos-zoom-motion.ts";

export const stepZoom = (zoom: ZoomLevel, delta: number) =>
  levels[
    Math.max(0, Math.min(levels.length - 1, levels.indexOf(zoom) + delta))
  ] ?? zoom;

const focusAt = (node: HTMLElement, x: number, y: number) => {
  const tile = node.ownerDocument
    .elementFromPoint(x, y)
    ?.closest("[data-photo-id]");
  const viewport = node.getBoundingClientRect();
  return {
    id: tile instanceof HTMLElement ? (tile.dataset.photoId ?? null) : null,
    x: x - viewport.left,
    y: Math.max(0, y - viewport.top),
  };
};

const periodAt = (node: HTMLElement, x: number, y: number) =>
  node.ownerDocument
    .elementFromPoint(x, y)
    ?.closest<HTMLElement>(".photos-period")
    ?.closest<HTMLElement>("[data-month]")?.dataset.month ?? null;

const pinch = (event: TouchEvent) => {
  const [a, b] = [...event.touches];
  return a && b && event.touches.length === 2
    ? {
        distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        x: (a.clientX + b.clientX) / 2,
        y: (a.clientY + b.clientY) / 2,
      }
    : null;
};

const typing = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("input,textarea,select,[contenteditable=true]") !== null;

type Msg = typeof Message.Type;
type Change = (level: ZoomLevel, x: number, y: number) => void;

const zoomOf = (node: HTMLElement) =>
  levels.find((level) => level === node.dataset.zoom) ?? defaultZoom;
const blocked = (node: HTMLElement) =>
  node.dataset.viewer === "true" ||
  node.ownerDocument.querySelector("dialog[open]") !== null;

const wheelListener = (node: HTMLElement, change: Change, preview: Preview) => {
  let wheelAmount = 0;
  let lastWheel = 0;
  return (event: WheelEvent) => {
    if (
      !(event.ctrlKey || event.metaKey) ||
      blocked(node) ||
      !node.contains(node.ownerDocument.activeElement) ||
      typing(event.target)
    ) {
      return;
    }
    event.preventDefault();
    if (event.timeStamp - lastWheel > 180) {
      wheelAmount = 0;
    }
    ({ timeStamp: lastWheel } = event);
    wheelAmount += event.deltaY * (event.deltaMode === 0 ? 1 : 20);
    preview(
      1 - Math.tanh(wheelAmount / 65) * 0.07,
      event.clientX,
      event.clientY
    );
    if (Math.abs(wheelAmount) >= 65) {
      change(
        stepZoom(zoomOf(node), wheelAmount < 0 ? 1 : -1),
        event.clientX,
        event.clientY
      );
      wheelAmount = 0;
    }
  };
};

const touchListener = (node: HTMLElement, change: Change, preview: Preview) => {
  let distance: number | null = null;
  return (event: TouchEvent) => {
    const point = pinch(event);
    if (point === null || blocked(node)) {
      distance = null;
      return;
    }
    event.preventDefault();
    const previous = distance ?? point.distance;
    if (point.distance !== previous) {
      preview(
        1 + Math.tanh(point.distance / previous - 1) * 0.22,
        point.x,
        point.y
      );
    }
    if (point.distance > previous * 1.28 || point.distance < previous / 1.28) {
      change(
        stepZoom(zoomOf(node), point.distance > previous ? 1 : -1),
        point.x,
        point.y
      );
      ({ distance } = point);
    } else {
      distance = previous;
    }
  };
};

const keyboardZoom = (key: string, zoom: ZoomLevel) => {
  switch (key) {
    case "0": {
      return defaultZoom;
    }
    case "+":
    case "=": {
      return stepZoom(zoom, 1);
    }
    case "-": {
      return stepZoom(zoom, -1);
    }
    default: {
      return null;
    }
  }
};

const keyListener =
  (node: HTMLElement, change: Change) => (event: KeyboardEvent) => {
    if (
      blocked(node) ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      typing(event.target)
    ) {
      return;
    }
    const next = keyboardZoom(event.key, zoomOf(node));
    if (next !== null) {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      change(next, rect.left + rect.width / 2, rect.top + rect.height / 2);
    }
  };

const watchTileFocus = (node: HTMLElement, opts: AddEventListenerOptions) => {
  const document = node.ownerDocument;
  let tile: Element | null = null;
  document.addEventListener(
    "focusin",
    ({ target }) => {
      tile =
        target instanceof Element && node.contains(target)
          ? target.closest("[data-photo-id]")
          : null;
    },
    opts
  );
  const observer = new MutationObserver(() => {
    if (tile !== null && !node.contains(tile)) {
      tile = null;
      if (document.activeElement === document.body && !blocked(node)) {
        node.focus({ preventScroll: true });
      }
    }
  });
  observer.observe(node, { childList: true, subtree: true });
  return observer;
};

const listen = (node: HTMLElement, emit: (message: Msg) => void) => {
  const document = node.ownerDocument;
  const window = document.defaultView;
  const stop = new AbortController();
  const preview = zoomMotion(node);
  let frame = 0;
  let shifted = false;
  const clearShift = () => {
    if (shifted) {
      shifted = false;
      emit(Message.ClearedFocalShift());
    }
  };
  const change: Change = (level, x, y) => {
    if (level !== zoomOf(node)) {
      const focus = focusAt(node, x, y);
      shifted = focus.id !== null;
      emit(
        Message.Zoomed({
          focus,
          jump: periodAt(node, x, y),
          zoom: level,
        })
      );
    }
  };
  const schedule = () => {
    if (!window || frame) {
      return;
    }
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      emit(
        Message.ArchiveMoved({
          viewport: {
            height: node.clientHeight,
            top: node.scrollTop,
            width: node.clientWidth || 1,
          },
        })
      );
    });
  };
  const touch = touchListener(node, change, preview);
  const endTouch = (event: TouchEvent) => {
    if (event.touches.length < 2) {
      clearShift();
    }
    touch(event);
  };
  const opts = { signal: stop.signal };
  node.addEventListener("pointermove", clearShift, opts);
  node.addEventListener("pointerleave", clearShift, opts);
  node.addEventListener("scroll", schedule, opts);
  node.addEventListener("wheel", wheelListener(node, change, preview), {
    ...opts,
    passive: false,
  });
  node.addEventListener("touchstart", touch, { ...opts, passive: false });
  node.addEventListener("touchmove", touch, { ...opts, passive: false });
  node.addEventListener("touchend", endTouch, opts);
  node.addEventListener("touchcancel", endTouch, opts);
  document.addEventListener("keydown", keyListener(node, change), opts);
  const preserveFocus = watchTileFocus(node, opts);
  const observer = new ResizeObserver(schedule);
  observer.observe(node);
  schedule();
  return () => {
    stop.abort();
    observer.disconnect();
    preserveFocus.disconnect();
    if (frame) {
      window?.cancelAnimationFrame(frame);
    }
  };
};

const Scroll = Schema.NullOr(
  Schema.Struct({ sequence: Schema.Finite, top: Schema.Finite })
);

export const watchArchive = Mount.makeStream(
  "WatchPhotoArchive",
  { args: { scroll: Scroll } },
  (node: HTMLElement, initial, changes) =>
    Stream.callback<Msg>((queue) =>
      Effect.gen(function* () {
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            listen(node, (message) => Queue.offerUnsafe(queue, message))
          ),
          (dispose) => Effect.sync(dispose)
        );
        let sequence = initial.scroll?.sequence;
        if (initial.scroll !== null) {
          node.scrollTop = initial.scroll.top;
        }
        yield* changes.pipe(
          Stream.runForEach(({ scroll }) =>
            Effect.sync(() => {
              if (scroll !== null && scroll.sequence !== sequence) {
                ({ sequence } = scroll);
                node.scrollTop = scroll.top;
              }
            })
          ),
          Effect.forkScoped
        );
      })
    )
);
