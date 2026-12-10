import type { Html } from "effect/ui/html";

import type { TimeSeriesPoint, TimeSeriesScale, TimeTick } from "./axis.ts";
import {
  nearestAt,
  scaleOf,
  timeLabel,
  timeTicks,
  valueTicks,
} from "./axis.ts";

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

// The plot's geometry is fixed, not stretched: hover must be pure
// math (pointer x over the plot's own width maps to a time), and an
// aspect-stretched svg would lie about where the pointer is. Narrow
// screens scroll the frame exactly as they scroll tables.
const WIDTH = 640;
const PLOT_HEIGHT = 160;
const TOP = 8;
const BOTTOM = PLOT_HEIGHT - 20;

export interface TimeSeriesChartOptions<M> {
  // The caller's word for a value: gridline labels and the hover
  // readout speak in it. The default is the bare number — honest, if
  // blunt; percent charts pass their own.
  readonly format?: ((value: number) => string) | undefined;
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
  // Unavailable: the source could not be read at all — a different
  // sentence from no-data, because it is a different fact.
  readonly unavailable?: string | undefined;
}

const yAt = (value: number, scale: TimeSeriesScale): number => {
  const span = scale.max - scale.min;
  const height = span === 0 ? 1 : span;
  return TOP + (BOTTOM - TOP) * (1 - (value - scale.min) / height);
};

const pathOf = (
  points: readonly TimeSeriesPoint[],
  scale: TimeSeriesScale,
  from: number,
  span: number
): string =>
  points
    .map((point) => {
      const x = ((point.at - from) / span) * WIDTH;
      return `${x.toFixed(1)},${yAt(point.value, scale).toFixed(1)}`;
    })
    .join(" ");

// The general time-series chart (DS-14): multiple named series over
// one shared axis system, value gridlines labelled at their lines, time
// ticks that land on clock boundaries, a hover readout that is pure
// math on the fixed plot, and a text alternative that speaks the
// trend for a reader who cannot see the lines.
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
  const from = Math.min(...ats);
  const to = Math.max(...ats);
  const span = to - from || 1;

  const grid = valueTicks(scale);
  const ticks: readonly TimeTick[] = timeTicks(from, to);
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
      const now = latest === undefined ? "none" : format(latest.value);
      return `${series.label}: now ${now}, range ${format(low)}–${format(high)}`;
    })
    .join("; ");

  // The hover readout: the nearest sample's time and every series'
  // value at it, in series order — the same order the legend reads.
  const readoutWords = (): string => {
    if (hoverAt === null) {
      return "";
    }
    const words = withData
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

  const plot = h.svg
    .attrs({
      "aria-hidden": "true",
      viewBox: `0 0 ${WIDTH} ${PLOT_HEIGHT}`,
    })
    .class("ts-chart");
  // Pointer handlers only when the caller listens: the chart without
  // hover is a picture, not a control.
  const { onHover } = options;
  const hoverAt = options.hoverAt ?? null;
  const interactive =
    onHover === undefined
      ? plot
      : plot
          .on("pointermove", (payload: { readonly x: number }) =>
            onHover(from + (payload.x / WIDTH) * span)
          )
          .on("pointerleave", () => onHover(null));

  return h.div
    .attrs({
      "aria-label": `${options.subject}. ${alternative}. Window ${timeLabel(
        from,
        crossesDays
      )} to ${timeLabel(to, false)}.`,
      role: "img",
      // The frame scrolls when the plot outgrows the viewport, and a
      // scrollable region belongs to the keyboard: axe fails the
      // frame without it, and rightly.
      tabindex: "0",
    })
    .class("chart-frame ts-frame")
    .children(
      interactive.children(
        h.g.children(
          ...grid.map((tick) =>
            h.line
              .attrs({
                x1: "0",
                x2: String(WIDTH),
                y1: String(yAt(tick.value, scale)),
                y2: String(yAt(tick.value, scale)),
              })
              .class("chart-grid")
          )
        ),
        ...withData.map((series, index) =>
          h.polyline
            .attrs({
              fill: "none",
              points: pathOf(series.points, scale, from, span),
              "stroke-width": "1.5",
            })
            .class(`chart-line ts-series-${index}`)
        ),
        ...ticks.map((tick) =>
          h.line
            .attrs({
              x1: String(((tick.at - from) / span) * WIDTH),
              x2: String(((tick.at - from) / span) * WIDTH),
              y1: String(TOP),
              y2: String(BOTTOM),
            })
            .class("chart-tick")
        ),
        hoverAt === null
          ? null
          : h.line
              .attrs({
                x1: String(((hoverAt - from) / span) * WIDTH),
                x2: String(((hoverAt - from) / span) * WIDTH),
                y1: String(TOP),
                y2: String(BOTTOM),
              })
              .class("chart-crosshair")
      ),
      // Gridline and tick labels are HTML, not svg text: they stay
      // legible at every width instead of scaling with the plot. The
      // positions are derived from the data — percentages of the
      // frame, not design constants.
      ...grid.map((tick) =>
        h.span
          .attrs({ "aria-hidden": "true" })
          .class("ts-value")
          .style({
            top: `${((yAt(tick.value, scale) / PLOT_HEIGHT) * 100).toFixed(2)}%`,
          })
          .children(format(tick.value))
      ),
      ...ticks.map((tick) =>
        h.span
          .attrs({ "aria-hidden": "true" })
          .class("ts-time")
          .style({
            left: `${(((tick.at - from) / span) * 100).toFixed(2)}%`,
          })
          .children(timeLabel(tick.at, tick.withDate))
      ),
      // The legend: the series' words beside their colour, because a
      // line without its name is a guess.
      h.ul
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
      // The hover readout, painted only when there is something to
      // say: one line, time first, then every series' value at it.
      hoverAt === null
        ? null
        : h.p
            .attrs({ "aria-hidden": "true" })
            .class("chart-readout")
            .children(readoutWords())
    );
};
