import type { Html } from "effect/ui/html";

import type {
  TimeSeriesPoint,
  TimeSeriesScale,
  TimeTick,
} from "../timeserieschart/axis.ts";
import {
  nearestAt,
  scaleOf,
  timeLabel,
  timeTicks,
  valueTicks,
} from "../timeserieschart/axis.ts";

import "./stackedareachart.css";

export type { TimeSeriesPoint } from "../timeserieschart/axis.ts";

// One named part of the whole. The series index picks the colour class;
// the legend carries the words, so colour is never the only carrier.
export interface StackedAreaSeries {
  readonly label: string;
  readonly points: readonly TimeSeriesPoint[];
}

export interface StackedAreaChartOptions<M> {
  // The caller's word for a value: gridline labels, the readout and the
  // text alternative all speak in it.
  readonly format?: ((value: number) => string) | undefined;
  // Hover is state the page owns, exactly as the TimeSeriesChart takes
  // it: where the readout points now, and the message a move or leave
  // emits.
  readonly hoverAt?: number | null | undefined;
  readonly onHover?: ((at: number | null) => M) | undefined;
  // Anchors pin the window's ends; the stack totals still keep the right
  // to exceed them, and a reading outside the window shows.
  readonly scale?: {
    readonly max?: number | undefined;
    readonly min?: number | undefined;
  };
  readonly series: readonly StackedAreaSeries[];
  readonly subject: string;
  // Unavailable: the source could not be read at all, a different fact
  // from no-data, so a different sentence.
  readonly unavailable?: string | undefined;
}

// The plot geometry is fixed, not stretched: hover maps pointer x over
// the plot's own width to a time, and a stretched svg would lie about
// where the pointer is. Narrow screens scroll the frame.
const WIDTH = 640;
const PLOT_HEIGHT = 160;
const TOP = 8;
const BOTTOM = PLOT_HEIGHT - 20;

const yAt = (value: number, scale: TimeSeriesScale): number => {
  const span = scale.max - scale.min;
  const height = span === 0 ? 1 : span;
  return TOP + (BOTTOM - TOP) * (1 - (value - scale.min) / height);
};
// One instant of the stack: each band's cumulative top in series order.
// Band N's top is the first N parts summed, so the bands compose the
// whole instead of covering each other.
interface StackSample {
  readonly at: number;
  readonly levels: readonly number[];
}

const stackSamples = (
  series: readonly StackedAreaSeries[]
): readonly StackSample[] => {
  const timestamps = [
    ...new Set(
      series.flatMap((entry) => entry.points.map((point) => point.at))
    ),
  ].toSorted((left, right) => left - right);
  const lookups = series.map(
    (entry) => new Map(entry.points.map((point) => [point.at, point.value]))
  );
  return timestamps.map((at) => {
    let running = 0;
    const levels = series.map((_entry, index) => {
      // A part absent at an instant contributes nothing to that instant's
      // whole; a shared sample grid is the caller's data decision.
      running += lookups[index]?.get(at) ?? 0;
      return running;
    });
    return { at, levels };
  });
};

export const StackedAreaChart = <M>(
  h: Html.H<M>,
  options: StackedAreaChartOptions<M>
) => {
  const format = options.format ?? ((value: number) => `${value}`);
  if (options.unavailable !== undefined) {
    return h.p
      .attr("role", "status")
      .class("sa-state")
      .children(options.unavailable);
  }
  const withData = options.series.filter((series) => series.points.length > 0);
  const noSamples = () =>
    h.p
      .attr("role", "status")
      .class("sa-state")
      .children("No samples in this window.");
  if (withData.length === 0) {
    return noSamples();
  }
  const stacked = stackSamples(withData);
  const last = stacked.at(-1);
  const first = stacked.at(0);
  if (first === undefined || last === undefined) {
    return noSamples();
  }
  const totals = stacked.map((sample) => sample.levels.at(-1) ?? 0);
  // A stacked area composes parts into a whole, so the window's floor is
  // zero unless the caller anchors another: a window floating above zero
  // would draw the stack as a slab with no visible base. The anchor and
  // the totals both feed the shared scale, which never clamps.
  const scale = scaleOf(totals, {
    max: options.scale?.max,
    min: options.scale?.min ?? 0,
  });
  if (scale === undefined) {
    return noSamples();
  }
  const from = first.at;
  const to = last.at;
  const span = to - from || 1;
  const xAt = (at: number): number => ((at - from) / span) * WIDTH;
  // The band is the area between its own cumulative top and the
  // cumulative top beneath it: top edge forward, lower edge reversed, so
  // the polygon closes on the running total it sits on.
  const bandPoints = (index: number): string => {
    const tops = stacked.map((sample) => {
      const level = sample.levels[index] ?? 0;
      return `${xAt(sample.at).toFixed(1)},${yAt(level, scale).toFixed(1)}`;
    });
    const bottoms = stacked.toReversed().map((sample) => {
      const level = index === 0 ? 0 : (sample.levels[index - 1] ?? 0);
      return `${xAt(sample.at).toFixed(1)},${yAt(level, scale).toFixed(1)}`;
    });
    return [...tops, ...bottoms].join(" ");
  };
  const grid = valueTicks(scale);
  const ticks: readonly TimeTick[] = timeTicks(from, to);
  const crossesDays =
    new Date(from).toDateString() !== new Date(to).toDateString();
  // The text alternative speaks the composition: each part's now and its
  // range, then the whole's total over the same window.
  const seriesWords = withData.map((series) => {
    const values = series.points.map((point) => point.value);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const latest = series.points.at(-1);
    const now = latest === undefined ? "none" : format(latest.value);
    return `${series.label}: now ${now}, range ${format(low)}–${format(high)}`;
  });
  const totalLow = Math.min(...totals);
  const totalHigh = Math.max(...totals);
  const totalNow = totals.at(-1);
  const totalWords =
    totalNow === undefined
      ? ""
      : `; total now ${format(totalNow)}, range ${format(totalLow)}–${format(totalHigh)}`;
  const alternative = `${seriesWords.join("; ")}${totalWords}`;
  const { onHover } = options;
  const hoverAt = options.hoverAt ?? null;
  const timestamps = [...new Set(stacked.map(({ at }) => at))].toSorted(
    (left, right) => left - right
  );

  // The readout: the nearest sample's time and every part's value at it,
  // in the same order the legend reads.
  const readoutWords = (): string => {
    if (hoverAt === null) {
      return "";
    }
    const selectedAt = nearestAt(
      timestamps.map((at) => ({ at, value: 0 })),
      hoverAt
    );
    const words = withData
      .map((series) => {
        const point =
          selectedAt === undefined
            ? undefined
            : series.points.find((candidate) => candidate.at === selectedAt);
        return point === undefined
          ? `${series.label}: no sample`
          : `${series.label} ${format(point.value)}`;
      })
      .join(", ");
    return `${timeLabel(selectedAt ?? hoverAt, crossesDays)} — ${words}`;
  };
  const moveKeyboard = (key: string, emit: (at: number | null) => M): M => {
    if (key === "Escape") {
      return emit(null);
    }
    if (key !== "ArrowLeft" && key !== "ArrowRight") {
      return emit(hoverAt);
    }
    const direction = key === "ArrowRight" ? 1 : -1;
    let index = timestamps.findIndex((at) => at === hoverAt);
    index = index < 0 ? (direction > 0 ? -1 : timestamps.length) : index;
    return emit(
      timestamps[
        Math.max(0, Math.min(timestamps.length - 1, index + direction))
      ] ?? null
    );
  };
  const plot = h.svg
    .attrs({
      "aria-hidden": "true",
      viewBox: `0 0 ${WIDTH} ${PLOT_HEIGHT}`,
    })
    .class("sa-chart");
  const interactive =
    onHover === undefined
      ? plot
      : plot
          .on("pointermove", (payload: { readonly x: number }) => {
            const pointerAt = from + (payload.x / WIDTH) * span;
            const nearest = nearestAt(
              timestamps.map((at) => ({ at, value: 0 })),
              pointerAt
            );
            return onHover(nearest ?? pointerAt);
          })
          .on("pointerleave", ({ pointerType }) =>
            pointerType === "touch" ? undefined : onHover(null)
          );

  const frame = h.div
    .attrs({
      "aria-label": `${options.subject}. ${alternative}. Window ${timeLabel(
        from,
        crossesDays
      )} to ${timeLabel(to, false)}.`,
      role: "img",
      // The frame scrolls when the plot outgrows the viewport, and a
      // scrollable region belongs to the keyboard.
      tabindex: "0",
    })
    .class("sa-frame");
  const interactiveFrame =
    onHover === undefined
      ? frame
      : frame.on("keydown", (event) => moveKeyboard(event.key, onHover));
  return interactiveFrame.children(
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
            .class("sa-grid")
        ),
        ...withData.map((_series, index) =>
          h.polygon
            .attrs({ points: bandPoints(index) })
            .class(`sa-band sa-series-${index}`)
        ),
        ...ticks.map((tick) =>
          h.line
            .attrs({
              x1: String(xAt(tick.at)),
              x2: String(xAt(tick.at)),
              y1: String(TOP),
              y2: String(BOTTOM),
            })
            .class("sa-tick")
        ),
        hoverAt === null
          ? null
          : h.line
              .attrs({
                x1: String(xAt(hoverAt)),
                x2: String(xAt(hoverAt)),
                y1: String(TOP),
                y2: String(BOTTOM),
              })
              .class("sa-crosshair")
      )
    ),
    // Gridline and tick labels are HTML over an opaque surface chip, so
    // they stay legible above the bands at every width.
    ...grid.map((tick) =>
      h.span
        .attrs({ "aria-hidden": "true" })
        .class("sa-value")
        .style({
          top: `${((yAt(tick.value, scale) / PLOT_HEIGHT) * 100).toFixed(2)}%`,
        })
        .children(format(tick.value))
    ),
    ...ticks.map((tick) =>
      h.span
        .attrs({ "aria-hidden": "true" })
        .class("sa-time")
        .style({ left: `${(((tick.at - from) / span) * 100).toFixed(2)}%` })
        .children(timeLabel(tick.at, tick.withDate))
    ),
    // The legend: each part's words beside its colour, because a band
    // without its name is a guess.
    h.ul
      .attrs({ "aria-hidden": "true" })
      .class("sa-legend")
      .children(
        ...withData.map((series, index) =>
          h.li.children(
            h.span.class(`sa-swatch sa-series-${index}`),
            series.label
          )
        )
      ),
    hoverAt === null
      ? null
      : h.p
          .attrs({ role: "status", "aria-live": "polite" })
          .class("sa-readout")
          .style({ "--sa-hover-x": `${((hoverAt - from) / span) * 100}%` })
          .children(readoutWords())
  );
};
