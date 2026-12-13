import type { MetricSeries } from "@homelab/domain/metrics";
import { Context } from "effect";
import type { Effect } from "effect";

import type { MetricsError } from "../errors.ts";

// A range query over the VM HTTP API. Seconds are what the API takes;
// the decoded history is in milliseconds like every chart point.
export interface RangeQuery {
  readonly endSeconds: number;
  readonly promql: string;
  readonly startSeconds: number;
  readonly stepSeconds: number;
}

// Ask which values a label takes. The label name is a constant; its
// values come back as the source reported them, in no assumed order.
export interface LabelValuesQuery {
  readonly label: string;
}

// The VictoriaMetrics client: every series of a range query, labels
// included, and the values of one label. A range answer is a list
// because a `by (node)` query is one series per node; dropping all but
// the first is how a chart silently loses nodes.
export class VictoriaMetricsClient extends Context.Service<
  VictoriaMetricsClient,
  {
    readonly queryRange: (
      query: RangeQuery
    ) => Effect.Effect<readonly MetricSeries[], MetricsError>;
    readonly labelValues: (
      query: LabelValuesQuery
    ) => Effect.Effect<readonly string[], MetricsError>;
  }
>()("homelab/VictoriaMetricsClient") {}
