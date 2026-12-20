import type { Html } from "effect/ui/html";

import type { TimeSeriesPoint } from "./axis.ts";
import { nearestAt, scaleOf, timeLabel } from "./axis.ts";
import { TimeSeriesPlot } from "./plot.ts";

import "./timeserieschart.css";

// The chart's public vocabulary: the sample shape every series is
// made of and the axis geometry DS-15 composes, re-exported so
// callers never reach into this folder's internals.
export type { TimeSeriesPoint, TimeSeriesScale } from "./axis.ts";
export { nearestAt, scaleOf, timeTicks, valueTicks } from "./axis.ts";

// One named series on the chart. The index picks the colour class —
// the palette is the token vocabulary, and the legend carries the
// words, so colour is never the only carrier.
export interface ChartSeries {
  readonly label: string;
  readonly points: readonly TimeSeriesPoint[];
}

export interface TimeSeriesChartOptions<M> {
  // The caller's word for a value: gridline labels and the hover
  // readout speak in it. The default is the bare number — honest, if
  // blunt; percent charts pass their own.
  readonly format?: ((value: number) => string) | undefined;
  // Only the chart being explored should speak when several share a cursor.
  readonly announceReadout?: boolean;
  // The caller's hover state, in both directions: where the readout
  // points now, and the message a pointer move or leave emits. Hover
  // is state the page owns, exactly like a table's sort, and its
  // empty value is null — the optional-property conventions stay for
  // absence of the option itself.
  readonly hoverAt?: number | null | undefined;
  readonly onHover?: ((at: number | null) => M) | undefined;
  // Anchors pin the value window's ends; absent ends are auto from
  // the data. A fixed window the data walks out of shows the walk.
  readonly scale?: {
    readonly max?: number | undefined;
    readonly min?: number | undefined;
  };
  readonly series: readonly ChartSeries[];
  readonly subject: string;
  // Keep sparse series aligned across adjacent charts without inventing samples.
  readonly timeWindow?: { readonly from: number; readonly to: number };
  // Unavailable: the source could not be read at all — a different
  // sentence from no-data, because it is a different fact.
  readonly unavailable?: string | undefined;
}

// The general time-series chart (DS-14): multiple named series over
// one shared axis system, value gridlines labelled at their lines, time
// ticks that land on clock boundaries, a hover readout, and a text
// alternative that speaks the trend for a reader who cannot see the lines.
/* oxlint-disable complexity -- this shared renderer owns all chart availability and keyboard and pointer readout paths. */
// slop: one renderer keeps series, actual sample timestamps, and hover reporting consistent for every chart consumer.
export const TimeSeriesChart = <M>(
  h: Html.H<M>,
  options: TimeSeriesChartOptions<M>
) => {
  const format = options.format ?? ((value: number) => `${value}`);
  if (options.unavailable !== undefined) {
    return h.p
      .attr("role", "status")
      .class("chart-state")
      .children(options.unavailable);
  }
  const withData = options.series.filter((series) => series.points.length > 0);
  if (withData.length === 0) {
    return h.p
      .attr("role", "status")
      .class("chart-state")
      .children("No samples in this window.");
  }
  const all = withData.flatMap((series) =>
    series.points.map((point) => point.value)
  );
  const scale = scaleOf(all, options.scale ?? {});
  if (scale === undefined) {
    return h.p
      .attr("role", "status")
      .class("chart-state")
      .children("No samples in this window.");
  }
  const ats = withData.flatMap((series) => series.points.map((p) => p.at));
  const from = options.timeWindow?.from ?? Math.min(...ats);
  const to = options.timeWindow?.to ?? Math.max(...ats);
  const crossesDays =
    new Date(from).toDateString() !== new Date(to).toDateString();

  // The text alternative speaks the whole trend, not the shape: each
  // series' latest value and its range over the window, then the
  // window itself.
  const alternative = withData
    .map((series) => {
      const values = series.points.map((point) => point.value);
      const low = Math.min(...values);
      const high = Math.max(...values);
      const latest = series.points.at(-1);
      const latestValue = latest === undefined ? "none" : format(latest.value);
      return `${series.label}: latest ${latestValue}, range ${format(low)}–${format(high)}`;
    })
    .join("; ");

  // The hover readout: the nearest sample's time and every series'
  // value at it, in series order — the same order the legend reads.
  const hoverAt = options.hoverAt ?? null;
  const readoutWords = (): string => {
    if (hoverAt === null) {
      return "";
    }
    const words = options.series
      .map((series) => {
        const at = nearestAt(series.points, hoverAt);
        const point =
          at === undefined
            ? undefined
            : series.points.find((candidate) => candidate.at === at);
        return point === undefined
          ? `${series.label}: no sample`
          : `${series.label} ${format(point.value)}`;
      })
      .join(", ");
    return `${timeLabel(hoverAt, crossesDays)} — ${words}`;
  };
  const timestamps = [
    ...new Set(withData.flatMap((series) => series.points.map(({ at }) => at))),
  ].toSorted((left, right) => left - right);
  const { onHover } = options;
  const hover =
    onHover === undefined
      ? undefined
      : (at: number | null) => {
          if (at === null) {
            return onHover(null);
          }
          const nearest = nearestAt(
            timestamps.map((timestamp) => ({ at: timestamp, value: 0 })),
            at
          );
          return onHover(nearest ?? null);
        };
  const frame = h.div
    .attrs({
      "aria-label": `${options.subject}. ${alternative}. Window ${timeLabel(
        from,
        crossesDays
      )} to ${timeLabel(to, false)}.`,
      role: "img",
      // A narrow chart can scroll, including by keyboard.
      tabindex: "0",
    })
    .class("ts-frame");
  const interactiveFrame =
    hover === undefined
      ? frame
      : frame.on("keydown", (event) => {
          if (event.key === "Escape") {
            return hover(null);
          }
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
            return hover(hoverAt);
          }
          const direction = event.key === "ArrowRight" ? 1 : -1;
          const activeAt =
            hoverAt === null
              ? undefined
              : nearestAt(
                  timestamps.map((at) => ({ at, value: 0 })),
                  hoverAt
                );
          let index =
            activeAt === undefined ? -1 : timestamps.indexOf(activeAt);
          if (index < 0 && direction < 0) {
            index = timestamps.length;
          }
          return hover(
            timestamps[
              Math.max(0, Math.min(timestamps.length - 1, index + direction))
            ] ?? null
          );
        });
  return interactiveFrame.children(
    TimeSeriesPlot(h, {
      format,
      from,
      hoverAt,
      onHover: hover,
      scale,
      series: withData.map(({ points }) => points),
      to,
    }),
    withData.length < 2
      ? null
      : h.ul
          .attrs({ "aria-hidden": "true" })
          .class("chart-legend")
          .children(
            ...withData.map((series, index) =>
              h.li.children(
                h.span.class(`chart-swatch ts-series-${index}`),
                series.label
              )
            )
          ),
    hoverAt === null
      ? null
      : h.p
          .attrs({
            "aria-live": options.announceReadout === false ? "off" : "polite",
            role: "status",
          })
          .class("chart-readout")
          .style({
            "--ts-hover-x": `${((hoverAt - from) / (to - from || 1)) * 100}%`,
          })
          .children(readoutWords())
  );
};
/* oxlint-enable complexity */
