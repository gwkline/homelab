import { overview, stepZoom } from "./photos-layout.ts";
import type { ZoomLevel } from "./photos-layout.ts";

interface Point {
  readonly x: number;
  readonly y: number;
}
type Send = (level: ZoomLevel, point: Point, offset: number) => void;

export const zoomMotion = (
  node: HTMLElement,
  current: () => ZoomLevel,
  send: Send
) => {
  const window = node.ownerDocument.defaultView;
  const reduced = window?.matchMedia("(prefers-reduced-motion: reduce)");
  let animation: Animation | undefined;
  let frame = 0;
  const stop = () => {
    window?.cancelAnimationFrame(frame);
    frame = 0;
  };
  const preview = (offset: number, point: Point, settle: boolean) => {
    stop();
    const level = current();
    const next = stepZoom(level, Math.sign(offset));
    if (Math.abs(offset) >= 1) {
      if (
        level !== next &&
        !reduced?.matches &&
        (overview(level) || overview(next))
      ) {
        animation?.cancel();
        animation = node.firstElementChild?.animate(
          [{ opacity: 0.35 }, { opacity: 1 }],
          {
            duration: 180,
            easing: "ease-out",
          }
        );
      }
      send(next, point, 0);
      return;
    }
    if (!window || reduced?.matches || level === next) {
      send(level, point, 0);
      return;
    }
    send(level, point, offset);
    if (settle && offset !== 0) {
      const start = window.performance.now() + 300;
      const animate = (now: number) => {
        if (current() !== level) {
          return;
        }
        const end = 1;
        const progress = Math.min(end, (now - start) / 150);
        if (progress >= 0) {
          send(level, point, offset * (1 - progress));
        }
        if (progress < 1) {
          frame = window.requestAnimationFrame(animate);
        }
      };
      frame = window.requestAnimationFrame(animate);
    }
  };
  return { preview, stop };
};

export const zoomWheel = (
  preview: ReturnType<typeof zoomMotion>["preview"],
  enabled: (event: WheelEvent) => boolean
) => {
  let amount = 0;
  let last = -Infinity;
  return (event: WheelEvent) => {
    if (!(event.ctrlKey || event.metaKey) || !enabled(event)) {
      return;
    }
    event.preventDefault();
    if (event.timeStamp - last > 300) {
      amount = 0;
    }
    last = event.timeStamp;
    amount -= (event.deltaY * (event.deltaMode === 0 ? 1 : 20)) / 65;
    preview(amount, { x: event.clientX, y: event.clientY }, true);
    if (Math.abs(amount) >= 1) {
      amount = 0;
    }
  };
};
