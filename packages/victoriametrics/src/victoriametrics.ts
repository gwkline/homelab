import type { MetricSeries } from "@homelab/domain/metrics";
import type { SeriesPoint } from "@homelab/domain/series";
import { Schema, Context } from "effect";
import type { Effect } from "effect";

import type { MetricsError } from "./errors.ts";

export interface InstantQuery {
  readonly promql: string;
}

export interface RangeQuery {
  readonly endSeconds: number;
  readonly promql: string;
  // Epoch seconds, as the VM API takes them.
  readonly startSeconds: number;
  readonly stepSeconds: number;
}

// One series of a grouped instant query, with the labels that identify
// it — the by() grouping of the query, as VM returns them.
export const InstantSample = Schema.Struct({
  labels: Schema.Record(Schema.String, Schema.String),
  value: Schema.Finite,
});
export type InstantSample = typeof InstantSample.Type;

// The metrics boundary. One instant query returns the scalar Console
// shows; a labeled instant query returns every series of a grouped
// query so callers can split readings by node; a range query returns
// one series of points for the charts.
export class VictoriaMetrics extends Context.Service<
  VictoriaMetrics,
  {
    readonly queryInstant: (
      query: InstantQuery
    ) => Effect.Effect<number | null, MetricsError>;
    readonly queryInstantLabeled: (
      query: InstantQuery
    ) => Effect.Effect<readonly InstantSample[], MetricsError>;
    readonly querySeries: (
      query: RangeQuery
    ) => Effect.Effect<readonly SeriesPoint[], MetricsError>;
    readonly querySeriesLabeled: (
      query: RangeQuery
    ) => Effect.Effect<readonly MetricSeries[], MetricsError>;
  }
>()("homelab/VictoriaMetrics") {}
