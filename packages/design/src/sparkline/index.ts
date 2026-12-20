import type { Html } from "effect/ui/html";

import { chartPointer } from "../chart-pointer.ts";

import "./sparkline.css";

// A series is either readable readings, absent samples, or a source that
// cannot answer. The last two are not a zero: a flat line at zero would
// claim a measurement nobody made.
export type SparklineState =
  | { readonly _tag: "ok"; readonly readings: readonly number[] }
  | { readonly _tag: "no-data" }
  | { readonly _tag: "unavailable" };

export interface SparklineOptions<M = unknown> {
  // Names the plotted series; the generated summary adds its observed values.
  readonly label: string;
  readonly state: SparklineState;
  // Formats values in the caller's unit and at its meaningful precision.
  readonly format?: ((value: number) => string) | undefined;
  // The box in viewBox units. The defaults are the spark tokens, so a
  // caller that has no opinion still gets the design's box.
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  // Timestamped readings enable datum tooltips. Untimestamped sparklines
  // keep their useful text alternative without inventing sample times.
  readonly points?:
    | readonly { readonly at: number; readonly value: number }[]
    | undefined;
  readonly maxGapMs?: number | undefined;
  readonly hoverAt?: number | null | undefined;
  readonly onHover?: ((at: number | null) => M) | undefined;
}

// --spark-width and --spark-height, in viewBox units.
const WIDTH = 240;
const HEIGHT = 48;

// A half-stroke inset keeps the line's ends inside the viewBox instead
// of clipping them; the readings still span the whole plot.
const INSET = 1;

export interface SparklineBox {
  readonly width: number;
  readonly height: number;
}

// The geometry is the model's: points are placed from the readings and
// the box once, and the view only renders the finished path.
export const sparklinePath = (
  readings: readonly number[],
  box: SparklineBox,
  timing?: { times: readonly number[]; maxGapMs: number }
): string => {
  const min = Math.min(...readings);
  const max = Math.max(...readings);
  const range = max - min;
  const left = INSET;
  const right = box.width - INSET;
  const top = INSET;
  const bottom = box.height - INSET;
  const times = timing?.times;
  const start = times?.[0] ?? 0;
  const duration = (times?.at(-1) ?? start) - start;
  const xAt = (index: number): number => {
    const at = times?.[index];
    if (at !== undefined && duration > 0) {
      return left + ((right - left) * (at - start)) / duration;
    }
    return readings.length === 1
      ? left
      : left + ((right - left) * index) / (readings.length - 1);
  };
  const move = (index: number) => {
    if (!index) {
      return true;
    }
    const before = times?.[index - 1];
    const at = times?.[index];
    return (
      before !== undefined &&
      at !== undefined &&
      timing !== undefined &&
      at - before > timing.maxGapMs
    );
  };
  const yAt = (value: number): number =>
    range === 0
      ? top + (bottom - top) / 2
      : top + (bottom - top) * (1 - (value - min) / range);
  const points = readings.map((value, index) => ({
    x: xAt(index),
    y: yAt(value),
  }));
  const [first] = points;
  if (first === undefined) {
    return "";
  }
  if (points.length === 1) {
    // One sample has no slope; draw its value across the box rather than
    // a point the eye cannot find.
    return `M ${left.toFixed(1)} ${first.y.toFixed(1)} L ${right.toFixed(1)} ${first.y.toFixed(1)}`;
  }
  return points
    .map((point, index) => {
      const startSegment = move(index);
      const isolated =
        startSegment && (index === points.length - 1 || move(index + 1));
      return `${startSegment ? "M" : "L"} ${point.x.toFixed(1)} ${point.y.toFixed(1)}${isolated ? " l 0 0" : ""}`;
    })
    .join(" ");
};

const NoData = <M>(h: Html.H<M>) =>
  h.span
    .attrs({ "data-sparkline-state": "no-data", role: "status" })
    .class("muted")
    .children("No samples yet.");

const Unavailable = <M>(h: Html.H<M>) =>
  h.span
    .attrs({ "data-sparkline-state": "unavailable", role: "status" })
    .class("muted")
    .children("Trend unavailable.");

/* oxlint-disable complexity -- this shared primitive composes availability states and timestamped pointer and keyboard interaction. */
// slop: the shared primitive keeps availability and pointer/keyboard behavior together for every sparkline consumer.
export const Sparkline = <M>(h: Html.H<M>, options: SparklineOptions<M>) => {
  if (options.state._tag === "no-data") {
    return NoData(h);
  }
  if (options.state._tag === "unavailable") {
    return Unavailable(h);
  }
  if (options.state.readings.length === 0) {
    return NoData(h);
  }
  const width = options.width ?? WIDTH;
  const height = options.height ?? HEIGHT;
  const { readings } = options.state;
  const latest = readings.at(-1);
  if (latest === undefined) {
    return NoData(h);
  }
  const format = options.format ?? String;
  const points = (options.points ?? []).toSorted(
    (left, right) => left.at - right.at
  );
  const firstPoint = points.at(0);
  const lastPoint = points.at(-1);
  const hoverAt = options.hoverAt ?? null;
  const { onHover } = options;
  let hovered: (typeof points)[number] | undefined;
  if (hoverAt !== null) {
    for (const point of points) {
      if (
        hovered === undefined ||
        Math.abs(point.at - hoverAt) < Math.abs(hovered.at - hoverAt)
      ) {
        hovered = point;
      }
    }
  }
  const move = (direction: -1 | 1, emit: (at: number | null) => M): M => {
    const ordered = points.toSorted((left, right) => left.at - right.at);
    const index = hovered === undefined ? -1 : ordered.indexOf(hovered);
    let next = index < 0 ? 0 : index + direction;
    if (index < 0 && direction < 0) {
      next = ordered.length - 1;
    }
    next = Math.max(0, Math.min(ordered.length - 1, next));
    return emit(ordered[next]?.at ?? null);
  };
  const low = Math.min(...readings);
  const high = Math.max(...readings);
  const svg = h.svg
    .attrs({
      "aria-label": `${options.label}: latest ${format(latest)}, range ${format(low)}–${format(high)}`,
      "data-sparkline-state": "ok",
      height: String(height),
      preserveAspectRatio: "none",
      role: "img",
      tabindex: onHover === undefined ? undefined : "0",
      viewBox: `0 0 ${width} ${height}`,
      width: String(width),
    })
    .class("sparkline")
    .children(
      h.path
        .attrs({
          d: sparklinePath(
            options.state.readings,
            { height, width },
            options.maxGapMs === undefined
              ? undefined
              : { maxGapMs: options.maxGapMs, times: points.map((p) => p.at) }
          ),
          fill: "none",
          "stroke-linecap": "round",
          "stroke-width": "1.5",
        })
        .attr("style", "stroke: var(--accent)")
    );
  const inspect = chartPointer(
    ".sparkline",
    firstPoint?.at ?? 0,
    lastPoint?.at ?? 0,
    onHover
  );
  const interactive =
    onHover === undefined || points.length === 0
      ? svg
      : svg
          .on("blur", () => onHover(null))
          .on("pointermove", inspect)
          .on("pointerup", (event) =>
            event.pointerType === "touch" ? inspect(event) : undefined
          )
          .on("pointerleave", ({ pointerType }) =>
            pointerType === "touch" ? undefined : onHover(null)
          )
          .on(
            "keydown",
            (event) => {
              if (event.key === "Escape") {
                return onHover(null);
              }
              if (event.key === "ArrowLeft") {
                return move(-1, onHover);
              }
              if (event.key === "ArrowRight") {
                return move(1, onHover);
              }
              if (event.key === "Home" || event.key === "End") {
                return onHover(
                  (event.key === "Home" ? firstPoint : lastPoint)?.at ?? null
                );
              }
            },
            { preventDefault: true }
          );
  return h.div
    .attrs({
      "aria-label": `${options.label}: latest ${format(latest)}, range ${format(low)}–${format(high)}`,
      role: "group",
    })
    .class("sparkline-frame")
    .style({
      "--spark-hover-x": `${!hovered || !firstPoint || !lastPoint || firstPoint.at === lastPoint.at ? 50 : ((hovered.at - firstPoint.at) / (lastPoint.at - firstPoint.at)) * 100}%`,
    })
    .children(
      interactive,
      hovered
        ? h.span.class("sparkline-guide").attr("aria-hidden", "true")
        : null,
      hovered === undefined
        ? null
        : h.p
            .attrs({ "aria-live": "polite", role: "status" })
            .class("sparkline-tooltip")
            .children(
              h.span.class("sr-only").children(`${options.label}: `),
              `${new Date(hovered.at).toLocaleTimeString([], { timeStyle: "medium" })} · ${format(hovered.value)}`
            )
    );
};
