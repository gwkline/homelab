import { Schema } from "effect";

// One point of a metric series: an epoch-millisecond timestamp and a
// single value. Charts consume arrays of these; the timestamps are
// millisecond integers because that is what VictoriaMetrics returns.
export const SeriesPoint = Schema.Struct({
  at: Schema.Finite,
  value: Schema.Finite,
});
export type SeriesPoint = typeof SeriesPoint.Type;
