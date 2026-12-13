import type { TimeSeriesScale } from "../timeserieschart/axis.ts";
import type { StackedAreaSeries } from "./index.ts";

export interface StackSample {
  readonly at: number;
  readonly levels: readonly number[];
}

const yAt = (
  value: number,
  scale: TimeSeriesScale,
  top: number,
  bottom: number
): number => {
  const span = scale.max - scale.min;
  const height = span === 0 ? 1 : span;
  return top + (bottom - top) * (1 - (value - scale.min) / height);
};

export const bandPoints = (
  samples: readonly StackSample[],
  index: number,
  from: number,
  span: number,
  scale: TimeSeriesScale,
  width: number,
  top: number,
  bottom: number
): string => {
  const tops = samples.map((sample) => {
    const level = sample.levels[index] ?? 0;
    return `${(((sample.at - from) / span) * width).toFixed(1)},${yAt(level, scale, top, bottom).toFixed(1)}`;
  });
  const lowers = samples.toReversed().map((sample) => {
    const level = index === 0 ? 0 : (sample.levels[index - 1] ?? 0);
    return `${(((sample.at - from) / span) * width).toFixed(1)},${yAt(level, scale, top, bottom).toFixed(1)}`;
  });
  return [...tops, ...lowers].join(" ");
};

export const stackSamples = (
  series: readonly StackedAreaSeries[]
): readonly StackSample[] => {
  const lookups = series.map(
    (entry) => new Map(entry.points.map((point) => [point.at, point.value]))
  );
  const timestamps = [
    ...new Set(
      series.flatMap((entry) => entry.points.map((point) => point.at))
    ),
  ]
    .filter((at) => lookups.every((lookup) => lookup.has(at)))
    .toSorted((left, right) => left - right);
  return timestamps.map((at) => {
    let running = 0;
    const levels = series.map((_entry, index) => {
      const value = lookups[index]?.get(at);
      if (value !== undefined) {
        running += value;
      }
      return running;
    });
    return { at, levels };
  });
};
