import type { SeriesPoint } from "@homelab/domain/series";
import type { Effect } from "effect";
import { Context } from "effect";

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

// The metrics boundary. One instant query returns the scalar the panel
// shows; a range query returns one series of points for the charts.
export class VictoriaMetrics extends Context.Service<
  VictoriaMetrics,
  {
    readonly queryInstant: (
      query: InstantQuery
    ) => Effect.Effect<number | null, MetricsError>;
    readonly querySeries: (
      query: RangeQuery
    ) => Effect.Effect<readonly SeriesPoint[], MetricsError>;
  }
>()("homelab/VictoriaMetrics") {}
