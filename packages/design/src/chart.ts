import type { Html } from "effect/ui/html";

// One charted series: a timestamp in epoch millis and a value in the
// chart's own unit (percent of capacity).
export interface ChartPoint {
  readonly at: number;
  readonly value: number;
}

// The chart window, in viewBox units; the svg stretches to its container
// while its CSS height stays fixed, so the line never squashes flat.
const WIDTH = 640;
const PLOT_HEIGHT = 120;
const TOP = 6;
const BOTTOM = PLOT_HEIGHT - 6;

const yAt = (value: number, max: number): number =>
  TOP + (BOTTOM - TOP) * (1 - value / max);

// Percent charts are anchored to 0–100: a line that only fills its own
// min–max would lie about where saturation begins.
const maxOf = (values: readonly number[]): number =>
  // slop: an axis floor, not a clamp on a reading
  Math.max(100, ...values);

// The window's ends. A window that crosses a day needs the date, or
// both ends read the same and the axis says nothing.
const timeAt = (at: number, withDate: boolean): string => {
  const date = new Date(at);
  const clock = date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (!withDate) {
    return clock;
  }
  const day = date.toLocaleDateString([], { day: "numeric", month: "short" });
  return `${day}, ${clock}`;
};

// The one chart this design has: a line over time with labelled gridline
// ends and a labelled time frame. The labels are HTML, not svg text, so
// they stay legible at every width instead of scaling with the plot.
export const LineChart = <M>(
  h: Html.H<M>,
  options: {
    readonly format?: ((value: number) => string) | undefined;
    readonly points: readonly ChartPoint[];
    readonly subject: string;
  }
) => {
  const sorted = options.points.toSorted((left, right) => left.at - right.at);
  const first = sorted.at(0);
  const last = sorted.at(-1);
  if (sorted.length < 2 || first === undefined || last === undefined) {
    return h.p
      .attr("role", "status")
      .class("chart-empty")
      .children("No samples in this window.");
  }
  const values = sorted.map((point) => point.value);
  const format = options.format ?? String;
  const max = maxOf(values);
  const span = last.at - first.at || 1;
  const xAt = (at: number): number => ((at - first.at) / span) * WIDTH;
  const path = sorted
    .map(
      (point) =>
        `${xAt(point.at).toFixed(1)},${yAt(point.value, max).toFixed(1)}`
    )
    .join(" ");
  const crossesDays =
    new Date(first.at).toDateString() !== new Date(last.at).toDateString();
  const low = Math.min(...values);
  const high = Math.max(...values);
  const lastValue = last.value;

  return h.div
    .attrs({
      // The trend in words, for a reader who cannot see the line.
      "aria-label":
        `${options.subject}: now ${format(lastValue)}, range ` +
        `${format(low)}–${format(high)}, ` +
        `window ${timeAt(first.at, crossesDays)} to ${timeAt(last.at, false)}.`,
      role: "group",
    })
    .class("chart-frame")
    .children(
      h.svg
        .attrs({
          preserveAspectRatio: "none",
          role: "group",
          "aria-label": `${options.subject} data points`,
          viewBox: `0 0 ${WIDTH} ${PLOT_HEIGHT}`,
        })
        .class("chart")
        .children(
          // Three gridlines; only the ends are labelled — a mid label
          // sits exactly where the line crosses.
          h.g.children(
            ...[0, max / 2, max].map((value) =>
              h.line
                .attrs({
                  x1: "0",
                  x2: String(WIDTH),
                  y1: String(yAt(value, max)),
                  y2: String(yAt(value, max)),
                })
                .class("chart-grid")
            )
          ),
          h.polyline
            .attrs({ fill: "none", points: path, "stroke-width": "1.5" })
            .class("chart-line"),
          ...sorted.map((point) =>
            h.circle
              .attrs({
                "aria-label": `${options.subject}, ${timeAt(point.at, crossesDays)}, ${format(point.value)}`,
                cx: String(xAt(point.at)),
                cy: String(yAt(point.value, max)),
                r: "3",
                tabindex: "0",
              })
              .class("chart-point")
              .children(
                h
                  .el("title")
                  .children(
                    `${timeAt(point.at, crossesDays)} · ${options.subject}: ${format(point.value)}`
                  )
              )
          )
        ),
      // Value labels at the gridline ends, outside the svg's scaling.
      h.span
        .attrs({ "aria-hidden": "true" })
        .class("chart-value chart-value-top")
        .children(format(max)),
      h.span
        .attrs({ "aria-hidden": "true" })
        .class("chart-value chart-value-bottom")
        .children(format(0)),
      // The window's ends: the left one carries the date when the
      // window crosses a day.
      h.span
        .attrs({ "aria-hidden": "true" })
        .class("chart-time chart-time-left")
        .children(timeAt(first.at, crossesDays)),
      h.span
        .attrs({ "aria-hidden": "true" })
        .class("chart-time chart-time-right")
        .children(timeAt(last.at, false))
    );
};
