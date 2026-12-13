import { Schema } from "effect";

import { SeriesPoint } from "./series.ts";

// One sample of a metric series is a chart point: an epoch-millisecond
// time and the value measured then. A metric sample and a chart point
// are the same thing, so a reading and a history share one definition.
export const MetricSample = SeriesPoint;
export type MetricSample = typeof MetricSample.Type;

// A metric series as a grouped query returns it: the labels that
// identify the series (the query's by() grouping) and the samples it
// carries. An ungrouped query is one series with empty labels.
export const MetricSeries = Schema.Struct({
  labels: Schema.Record(Schema.String, Schema.String),
  samples: Schema.Array(MetricSample),
});
export type MetricSeries = typeof MetricSeries.Type;

// The answer to asking for a metric: the series when the source has
// one, or a typed reason it has none. unavailable and no-data are not
// interchangeable — the first says the source could not answer, the
// second that it answered and had nothing — and neither is a zero
// wearing the shape of a reading.
export const MetricReading = Schema.Union([
  Schema.TaggedStruct("present", { series: MetricSeries }),
  Schema.TaggedStruct("unavailable", {}),
  Schema.TaggedStruct("no-data", {}),
]);
export type MetricReading = typeof MetricReading.Type;
