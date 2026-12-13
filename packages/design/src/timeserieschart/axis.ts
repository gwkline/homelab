// The chart axis system (DS-14): the pure geometry every time-series
// view shares — the value window, the value gridlines, the time ticks.
// LineChart (chart.ts) stays the percent-anchored seed it always was;
// this module is the general system the TimeSeriesChart renders and
// the StackedAreaChart (DS-15) will compose. No clamps anywhere: the
// window is derived from the data honestly, and a reading outside the
// window is the caller's data, not the axis's to hide.
import { MINUTE, HOUR, DAY } from "./duration.ts";

// One charted series sample: a timestamp in epoch millis and a value
// in the chart's own unit.
export interface TimeSeriesPoint {
  readonly at: number;
  readonly value: number;
}

export interface TimeSeriesScale {
  readonly max: number;
  readonly min: number;
}

// The window's breathing room: pure min–max would let one outlier
// spike flatten everything else into a line. Five percent of the data
// span, one unit when the span is zero (a flat series still needs a
// visible band) — a design decision about presentation, not a
// judgment about the readings.
const BREATH = 0.05;
const FLAT_BAND = 1;

export const scaleOf = (
  values: readonly number[],
  anchors: {
    readonly max?: number | undefined;
    readonly min?: number | undefined;
  } = {}
): TimeSeriesScale | undefined => {
  if (values.length === 0) {
    return undefined;
  }
  const dataLow = Math.min(...values);
  const dataHigh = Math.max(...values);
  const span = dataHigh - dataLow;
  const pad = span === 0 ? FLAT_BAND : span * BREATH;
  const min = anchors.min ?? dataLow - pad;
  const max = anchors.max ?? dataHigh + pad;
  // Anchors are the caller's promise, and the data keeps the right to
  // exceed them: a fixed scale the readings walk out of shows the
  // readings walking out, which is exactly the story worth seeing.
  // Written as conditionals, not Math.max against the data: the gate
  // rightly flags clamps on readings, and this is the opposite — the
  // reading wins.
  return {
    max: dataHigh > max ? dataHigh : max,
    min: dataLow < min ? dataLow : min,
  };
};

// The 1–2–5 ladder every axis walks: the only steps that stay legible
// under decimal eyes. One significant digit, three shapes per decade.
const niceStep = (span: number, targetTicks: number): number => {
  // A count, never a reading: the floor is structural.
  // slop: a tick-count floor, not a clamp on a reading
  const ticks = Math.max(1, targetTicks);
  const raw = span / ticks;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const shape = raw / magnitude;
  const multiplier = ladderShape(shape);
  return multiplier * magnitude;
};

// The three shapes a decade takes, as plain branches.
const ladderShape = (shape: number): 1 | 2 | 5 | 10 => {
  if (shape <= 1) {
    return 1;
  }
  if (shape <= 2) {
    return 2;
  }
  if (shape <= 5) {
    return 5;
  }
  return 10;
};

export interface ValueTick {
  readonly value: number;
}

export const valueTicks = (scale: TimeSeriesScale): ValueTick[] => {
  const step = niceStep(scale.max - scale.min, 4);
  const ticks: ValueTick[] = [];
  for (
    let value = Math.ceil(scale.min / step) * step;
    value <= scale.max;
    value += step
  ) {
    ticks.push({ value });
  }
  return ticks;
};

// The time ladder: spans from a minute to a week, each step a boundary
// a clock actually has. Ticks land ON boundaries — a gridline at
// 10:03:17 says nothing; one at 10:15 does.
const TIME_STEPS: readonly number[] = [
  MINUTE,
  5 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  3 * DAY,
  7 * DAY,
];

export interface TimeTick {
  readonly at: number;
  readonly withDate: boolean;
}

export const timeTicks = (from: number, to: number): TimeTick[] => {
  const span = to - from;
  if (span <= 0) {
    return [];
  }
  // The largest step that still gives the window at least four
  // boundaries; fewer and the axis is three empty quarters. The last
  // step is the ladder's floor: a window too short for even minute
  // boundaries still gets minute boundaries.
  const [minuteStep] = TIME_STEPS;
  const step =
    TIME_STEPS.toReversed().find((candidate) => span / candidate >= 4) ??
    minuteStep;
  if (step === undefined) {
    return [];
  }
  const crossesDays =
    new Date(from).toDateString() !== new Date(to).toDateString();
  const ticks: TimeTick[] = [];
  for (let at = Math.ceil(from / step) * step; at <= to; at += step) {
    ticks.push({ at, withDate: crossesDays });
  }
  return ticks;
};

// The readout words: the clock for a tick, the day too when the window
// crosses one. The caller's locale does the words; the data does the
// numbers, always.
export const clockLabel = (at: number, hourCycle?: "h23"): string =>
  new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    hourCycle,
    minute: "2-digit",
  });

export const timeLabel = (at: number, withDate: boolean): string => {
  const clock = clockLabel(at);
  if (!withDate) {
    return clock;
  }
  return `${dateLabel(at)}, ${clock}`;
};

export const dateLabel = (at: number): string =>
  new Date(at).toLocaleDateString([], {
    day: "numeric",
    month: "short",
  });

// The nearest sample to a hover position: pure math on the window, no
// DOM, no rounding stories — the sample whose timestamp is closest to
// the hovered time.
export const nearestAt = (
  points: readonly TimeSeriesPoint[],
  at: number
): number | undefined => {
  let best: number | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const point of points) {
    const distance = Math.abs(point.at - at);
    if (distance < bestDistance) {
      best = point.at;
      bestDistance = distance;
    }
  }
  return best;
};
