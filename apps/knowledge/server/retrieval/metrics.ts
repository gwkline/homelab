import { Data, Effect, Result, Schema } from "effect";

import type { EmbeddingReport as StoredEmbeddingReport } from "./store.ts";

// The embedding report as it crosses from a store into the exposition. The
// counts are real readings: a negative or fractional chunk count cannot come
// from a live corpus, so the Effect below refuses it rather than rendering a
// number nobody measured.
const StoredEmbeddingModelSchema = Schema.Struct({
  chunks: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  model: Schema.NonEmptyString,
});

export const EmbeddingReportSchema = Schema.Struct({
  configuredModel: Schema.NonEmptyString,
  storedModels: Schema.Array(StoredEmbeddingModelSchema),
});
export type EmbeddingReport = typeof EmbeddingReportSchema.Type;

export const MetricsErrorKind = Schema.Literals(["invalid-report"]);

export class MetricsError extends Data.TaggedError("MetricsError")<{
  readonly kind: typeof MetricsErrorKind.Type;
  readonly message: string;
}> {}

/** Chunks the vector channel ignores because another model embedded them. */
export const mismatchedChunks = (report: EmbeddingReport): number =>
  report.storedModels
    .filter((stored) => stored.model !== report.configuredModel)
    .reduce((sum, stored) => sum + stored.chunks, 0);

const labelValue = (value: string): string =>
  value
    .replaceAll("\\", String.raw`\\`)
    .replaceAll('"', String.raw`\"`)
    .replaceAll("\n", String.raw`\n`);

/** Prometheus text exposition; the report is null for stores without one. */
export interface SourceStalenessReport {
  readonly sources: number;
  readonly stale: number;
}

const render = (
  vectorSearch: boolean,
  report: EmbeddingReport | null,
  staleness: SourceStalenessReport | null = null
): string => {
  const lines = [
    "# HELP knowledge_vector_search_enabled 1 when a real embedding model backs the vector channel; 0 serves every search BM25-only.",
    "# TYPE knowledge_vector_search_enabled gauge",
    `knowledge_vector_search_enabled ${vectorSearch ? 1 : 0}`,
  ];
  if (report !== null) {
    lines.push(
      "# HELP knowledge_embedding_model_mismatch_chunks Live embedded chunks whose model differs from the configured query model; the vector channel ignores them until a re-embed.",
      "# TYPE knowledge_embedding_model_mismatch_chunks gauge",
      `knowledge_embedding_model_mismatch_chunks{configured_model="${labelValue(report.configuredModel)}"} ${mismatchedChunks(report)}`
    );
  }
  if (staleness !== null) {
    lines.push(
      "# HELP knowledge_sources_stale Registered sources whose last successful ingest is older than the freshness budget.",
      "# TYPE knowledge_sources_stale gauge",
      `knowledge_sources_stale ${staleness.stale}`,
      "# HELP knowledge_sources_registered Registered ingest sources.",
      "# TYPE knowledge_sources_registered gauge",
      `knowledge_sources_registered ${staleness.sources}`
    );
  }
  return `${lines.join("\n")}\n`;
};

const decodeReport = Schema.decodeUnknownResult(EmbeddingReportSchema);

// New primary: the report arrives unknown and is decoded before any number
// reaches the exposition. A malformed report is an issue, not a zero.
export const renderMetricsEffect = (
  vectorSearch: boolean,
  report: unknown,
  staleness: SourceStalenessReport | null = null
): Effect.Effect<string, MetricsError> =>
  Effect.gen(function* renderMetricsBoundary() {
    if (report === null) {
      return render(vectorSearch, null, staleness);
    }
    const decoded = yield* Effect.fromResult(
      Result.mapError(
        decodeReport(report),
        (issue) =>
          new MetricsError({ kind: "invalid-report", message: issue.message })
      )
    );
    return render(vectorSearch, decoded, staleness);
  });

// Synchronous rendering for a report the store already validated.
export const renderMetrics = (
  vectorSearch: boolean,
  report: StoredEmbeddingReport | null,
  staleness: SourceStalenessReport | null = null
): string => render(vectorSearch, report, staleness);
