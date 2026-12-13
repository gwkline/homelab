import { Data } from "effect";

// Every failure the metrics boundary can surface, with the HTTP status
// when one was answered. Fixed strings and statuses only: VictoriaMetrics
// answers unauthenticated from inside the cluster, so there is nothing
// sensitive to leak either way. Kinds stay distinct: "query" for
// unreachable, refused, slow, or status-failing calls; "decode" for
// answers that do not match the API contract; "config" never leaves this
// layer's defaults.
export class MetricsError extends Data.TaggedError("MetricsError")<{
  readonly kind: "config" | "query" | "decode";
  readonly message: string;
  readonly status: number;
}> {}

export const metricsError = (
  kind: MetricsError["kind"],
  message: string,
  status = 0
): MetricsError => new MetricsError({ kind, message, status });
