import type { Html } from "effect/ui/html";

// A series is either readable readings, absent samples, or a source that
// cannot answer. The last two are not a zero: a flat line at zero would
// claim a measurement nobody made.
export type SparklineState =
  | { readonly _tag: "ok"; readonly readings: readonly number[] }
  | { readonly _tag: "no-data" }
  | { readonly _tag: "unavailable" };

export interface SparklineOptions {
  // Names the plotted series; the generated summary adds its observed values.
  readonly label: string;
  readonly state: SparklineState;
  // Formats values in the caller's unit and at its meaningful precision.
  readonly format?: ((value: number) => string) | undefined;
  // The box in viewBox units. The defaults are the spark tokens, so a
  // caller that has no opinion still gets the design's box.
  readonly width?: number | undefined;
  readonly height?: number | undefined;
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
  box: SparklineBox
): string => {
  const min = Math.min(...readings);
  const max = Math.max(...readings);
  const range = max - min;
  const left = INSET;
  const right = box.width - INSET;
  const top = INSET;
  const bottom = box.height - INSET;
  const xAt = (index: number): number =>
    readings.length === 1
      ? left
      : left + ((right - left) * index) / (readings.length - 1);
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
    .map(
      (point, index) =>
        `${index === 0 ? "M" : "L"} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`
    )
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

export const Sparkline = <M>(h: Html.H<M>, options: SparklineOptions) => {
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
  const low = Math.min(...readings);
  const high = Math.max(...readings);
  return h.svg
    .attrs({
      "aria-label": `${options.label}: latest ${format(latest)}, range ${format(low)}–${format(high)}`,
      "data-sparkline-state": "ok",
      height: String(height),
      preserveAspectRatio: "none",
      role: "img",
      viewBox: `0 0 ${width} ${height}`,
      width: String(width),
    })
    .class("sparkline")
    .children(
      h.path
        .attrs({
          d: sparklinePath(options.state.readings, { height, width }),
          fill: "none",
          "stroke-width": "1.5",
        })
        .attr("style", "stroke: var(--accent)")
    );
};
