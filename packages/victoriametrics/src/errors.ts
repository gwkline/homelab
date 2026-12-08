import { Data } from "effect";

// Every failure the metrics boundary can surface. Fixed strings and
// statuses only: VictoriaMetrics answers unauthenticated from inside the
// cluster, so there is nothing sensitive to leak either way.
export class MetricsError extends Data.TaggedError("MetricsError")<{
  readonly kind: "config" | "query" | "decode";
  readonly message: string;
}> {}
