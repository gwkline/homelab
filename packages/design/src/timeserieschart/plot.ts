import type { Html } from "effect/ui/html";

import type { TimeSeriesPoint, TimeSeriesScale } from "./axis.ts";
import { clockLabel, dateLabel, timeTicks, valueTicks } from "./axis.ts";

const PLOT_WIDTH = 640;
const PLOT_HEIGHT = 144;
const TOP = 10;
const BOTTOM = PLOT_HEIGHT - 12;
const MAX_TICK_INTERVALS = 4;

const yAt = (value: number, scale: TimeSeriesScale): number => {
  const span = scale.max - scale.min;
  const height = span === 0 ? 1 : span;
  return TOP + (BOTTOM - TOP) * (1 - (value - scale.min) / height);
};

const pathOf = (
  points: readonly TimeSeriesPoint[],
  scale: TimeSeriesScale,
  xAt: (at: number) => number
): string =>
  points
    .map((point) => {
      const x = xAt(point.at) * PLOT_WIDTH;
      return `${x.toFixed(1)},${yAt(point.value, scale).toFixed(1)}`;
    })
    .join(" ");

export const TimeSeriesPlot = <M>(
  h: Html.H<M>,
  {
    format,
    from,
    hoverAt,
    onHover,
    scale,
    series,
    to,
  }: {
    readonly format: (value: number) => string;
    readonly from: number;
    readonly hoverAt: number | null;
    readonly onHover: ((at: number | null) => M) | undefined;
    readonly scale: TimeSeriesScale;
    readonly series: readonly (readonly TimeSeriesPoint[])[];
    readonly to: number;
  }
) => {
  const span = to - from;
  const xAt = (at: number) => (span === 0 ? 0.5 : (at - from) / span);

  const grid = valueTicks(scale);
  const clockTicks = timeTicks(from, to);
  const [firstTick, secondTick] = clockTicks;
  const tickIntervals =
    firstTick === undefined || secondTick === undefined
      ? 1
      : span / (secondTick.at - firstTick.at);
  // Keep the axis readable in a dashboard column while retaining clock boundaries.
  const stride = Math.ceil(tickIntervals / MAX_TICK_INTERVALS);
  const ticks = clockTicks.filter((_, index) => index % stride === 0);
  const plot = h.svg
    .attrs({
      "aria-hidden": "true",
      preserveAspectRatio: "none",
      viewBox: `0 0 ${PLOT_WIDTH} ${PLOT_HEIGHT}`,
    })
    .class("ts-chart");
  const interactive =
    onHover === undefined
      ? plot
      : plot
          .on("pointermove", ({ x, y }) => {
            // The HTML host reports viewport coordinates. Read the current
            // plot bounds so scrolling and resizing preserve the time under
            // the pointer.
            const box = globalThis.document
              ?.elementFromPoint(x, y)
              ?.closest(".ts-chart")
              ?.getBoundingClientRect();
            return onHover(
              box === undefined || box.width === 0
                ? null
                : from + ((x - box.left) / box.width) * span
            );
          })
          .on("pointerleave", ({ pointerType }) =>
            pointerType === "touch" ? undefined : onHover(null)
          );

  return h.div
    .class("ts-axes")
    .style({
      "--ts-tick-intervals": String(tickIntervals / stride),
    })
    .children(
      h.div
        .attrs({ "aria-hidden": "true" })
        .class("ts-values")
        .children(
          ...grid.map((tick) =>
            h.span
              .style({
                top: `${(yAt(tick.value, scale) / PLOT_HEIGHT) * 100}%`,
              })
              .children(format(tick.value))
          )
        ),
      h.div.class("ts-plot").children(
        interactive.children(
          ...grid.map((tick) =>
            h.line
              .attrs({
                x1: "0",
                x2: String(PLOT_WIDTH),
                y1: String(yAt(tick.value, scale)),
                y2: String(yAt(tick.value, scale)),
              })
              .class("chart-grid")
          ),
          ...ticks.map((tick) =>
            h.line
              .attrs({
                x1: String(xAt(tick.at) * PLOT_WIDTH),
                x2: String(xAt(tick.at) * PLOT_WIDTH),
                y1: String(TOP),
                y2: String(BOTTOM + 4),
              })
              .class("chart-tick")
          ),
          ...series.map((points, index) => {
            const seriesClass = `ts-series-${index}`;
            const [point] = points;
            if (points.length === 1 && point !== undefined) {
              const x = String(xAt(point.at) * PLOT_WIDTH);
              const y = String(yAt(point.value, scale));
              return h.line
                .attrs({ x1: x, x2: x, y1: y, y2: y })
                .class(`ts-point ${seriesClass}`);
            }
            return h.polyline
              .attrs({
                fill: "none",
                points: pathOf(points, scale, xAt),
              })
              .class(`ts-line ${seriesClass}`);
          }),
          hoverAt === null
            ? null
            : h.line
                .attrs({
                  x1: String(xAt(hoverAt) * PLOT_WIDTH),
                  x2: String(xAt(hoverAt) * PLOT_WIDTH),
                  y1: String(TOP),
                  y2: String(BOTTOM),
                })
                .class("chart-crosshair")
        ),
        ticks.length === 0
          ? null
          : h.div
              .attrs({ "aria-hidden": "true" })
              .class("ts-times")
              .children(
                ...ticks.map((tick) =>
                  h.span
                    .class("ts-time")
                    .style({ left: `${xAt(tick.at) * 100}%` })
                    .children(
                      clockLabel(tick.at, "h23"),
                      tick.withDate ? h.span.children(dateLabel(tick.at)) : null
                    )
                )
              )
      )
    );
};
