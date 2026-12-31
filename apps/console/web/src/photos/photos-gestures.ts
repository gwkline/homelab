import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

import { defaultZoom, levels, overview, stepZoom } from "./photos-layout.ts";
import type { ZoomLevel } from "./photos-layout.ts";
import { Message } from "./photos-message.ts";
import { zoomMotion, zoomWheel } from "./photos-zoom-motion.ts";

const focusAt = (node: HTMLElement, x: number, y: number) => {
  const tile = node.ownerDocument
    .elementFromPoint(x, y)
    ?.closest("[data-photo-id]");
  const viewport = node.getBoundingClientRect();
  return {
    id: tile instanceof HTMLElement ? (tile.dataset.photoId ?? null) : null,
    y: Math.max(0, y - viewport.top),
  };
};

const periodAt = (node: HTMLElement, x: number, y: number) =>
  node.ownerDocument
    .elementFromPoint(x, y)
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

const touchListener = (
  node: HTMLElement,
  preview: ReturnType<typeof zoomMotion>["preview"]
) => {
  const threshold = 1.28;
  let distance: number | null = null;
  let last: ReturnType<typeof pinch> = null;
  return (event: TouchEvent) => {
    const point = pinch(event);
    if (point === null || blocked(node)) {
      if (last) {
        preview(0, last, false);
      }
      distance = null;
      last = null;
      return;
    }
    event.preventDefault();
    last = point;
    const previous = distance ?? point.distance;
    const offset =
      Math.log(point.distance / (previous || point.distance || 1)) /
      Math.log(threshold);
    if (Number.isFinite(offset)) {
      preview(offset, point, false);
    }
    if (Math.abs(offset) >= 1) {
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
  const stop = new AbortController();
  let anchor: { key: string; level: ZoomLevel; x: number; y: number } | null =
    null;
  let focal: ReturnType<typeof focusAt> | null = null;
  const motion = zoomMotion(
    node,
    () => zoomOf(node),
    (level, { x, y }, offset) => {
      const current = zoomOf(node);
      if (level === current) {
        const focus = focal ?? focusAt(node, x, y);
        focal = offset === 0 ? null : focus;
        emit(Message.Zoomed({ focus, jump: null, offset, zoom: level }));
        return;
      }
      const key =
        anchor?.level === current && anchor.x === x && anchor.y === y
          ? anchor.key
          : periodAt(node, x, y);
      anchor = key && overview(level) ? { key, level, x, y } : null;
      emit(
        Message.Zoomed({
          focus: focal ?? focusAt(node, x, y),
          jump: overview(current) || overview(level) ? key : null,
          zoom: level,
        })
      );
      focal = null;
    }
  );
  const moved = () =>
    emit(
      Message.ArchiveMoved({
        atBottom: node.scrollHeight - node.clientHeight - node.scrollTop <= 1,
        viewport: {
          height: node.clientHeight,
          top: node.scrollTop,
          width: node.clientWidth || 1,
        },
      })
    );
  const touch = touchListener(node, motion.preview);
  const opts = { signal: stop.signal };
  const clearAnchor = () => {
    anchor = null;
  };
  node.addEventListener("pointermove", clearAnchor, opts);
  node.addEventListener("pointerleave", clearAnchor, opts);
  node.addEventListener(
    "scroll",
    () => {
      if (node.dataset.atEnd === "true") {
        moved();
      }
    },
    opts
  );
  const wheel = zoomWheel(
    motion.preview,
    ({ target }) =>
      !blocked(node) && node.contains(document.activeElement) && !typing(target)
  );
  node.addEventListener("wheel", wheel, {
    ...opts,
    passive: false,
  });
  node.addEventListener("touchstart", touch, { ...opts, passive: false });
  node.addEventListener("touchmove", touch, { ...opts, passive: false });
  node.addEventListener("touchend", touch, opts);
  node.addEventListener("touchcancel", touch, opts);
  document.addEventListener(
    "keydown",
    keyListener(node, (level, x, y) => {
      const delta = levels.indexOf(level) - levels.indexOf(zoomOf(node));
      if (Math.abs(delta) <= 1) {
        motion.preview(delta, { x, y }, false);
      } else {
        motion.stop();
        focal = null;
        emit(
          Message.Zoomed({
            focus: focusAt(node, x, y),
            jump: null,
            zoom: level,
          })
        );
      }
    }),
    opts
  );
  const preserveFocus = watchTileFocus(node, opts);
  const observer = new ResizeObserver(moved);
  observer.observe(node);
  moved();
  return () => {
    motion.stop();
    stop.abort();
    observer.disconnect();
    preserveFocus.disconnect();
  };
};

const Scroll = Schema.NullOr(
  Schema.Struct({
    end: Schema.Boolean,
    sequence: Schema.Finite,
    top: Schema.Finite,
  })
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
          node.scrollTop = initial.scroll.end
            ? node.scrollHeight
            : initial.scroll.top;
        }
        yield* changes.pipe(
          Stream.runForEach(({ scroll }) =>
            Effect.sync(() => {
              if (scroll !== null && scroll.sequence !== sequence) {
                ({ sequence } = scroll);
                node.scrollTop = scroll.end ? node.scrollHeight : scroll.top;
              }
            })
          ),
          Effect.forkScoped
        );
      })
    )
);
