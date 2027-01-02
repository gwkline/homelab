import { Data, Schema } from "effect";

// The retrieval boundary's shapes. Every value that crosses a store edge is a
// `Schema`: the memory and Postgres backends decode against these same
// definitions, so an impossible field is an issue at the edge instead of an
// odd record in a result. The Promise interface supports callers outside the
// Effect runtime; the HTTP app can also use the typed Effect search method.

// The channels the service can serve. A value outside this set has no ranker.
export const RetrievalModeSchema = Schema.Literals([
  "bm25",
  "vector",
  "hybrid",
]);
export type RetrievalMode = typeof RetrievalModeSchema.Type;

// The origins a chunk cites: the registered ingest kinds plus a git sync and
// a note, which cite a source without being a registered ingest source.
export const SourceKindSchema = Schema.Literals([
  "github",
  "file",
  "url",
  "web",
  "git",
  "note",
]);
export type SourceKind = typeof SourceKindSchema.Type;

// Superseded versions stay citable; deleted ones never reach a channel but
// the console still lists them in document history.
export const VersionStatusSchema = Schema.Literals([
  "current",
  "superseded",
  "deleted",
]);
export type VersionStatus = typeof VersionStatusSchema.Type;

// A citation anchor locates a chunk in its source. Offsets are 0-based
// character ranges; a heading names the chain the chunk sits under. A
// heading with no value names nothing, so the field is required when present.
export const CitationAnchorSchema = Schema.Struct({
  end: Schema.optional(Schema.Natural),
  start: Schema.optional(Schema.Natural),
  type: Schema.Literals(["offset", "heading"]),
  value: Schema.optional(Schema.NonEmptyString),
});
export type CitationAnchor = typeof CitationAnchorSchema.Type;

export const DocumentVersionSchema = Schema.Struct({
  commit: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  status: VersionStatusSchema,
  versionId: Schema.NonEmptyString,
});
export type DocumentVersion = typeof DocumentVersionSchema.Type;

export const SourceRefSchema = Schema.Struct({
  kind: SourceKindSchema,
  path: Schema.NullOr(Schema.String),
  sourceId: Schema.NonEmptyString,
  url: Schema.NullOr(Schema.String),
});
export type SourceRef = typeof SourceRefSchema.Type;

// Provenance is the ingestion event that produced the chunk; it is audit
// data and is never logged.
export const ChunkProvenanceSchema = Schema.Struct({
  ingestedAt: Schema.String,
  ingestionEventId: Schema.NonEmptyString,
});
export type ChunkProvenance = typeof ChunkProvenanceSchema.Type;

// The query embedding is absent when no real model is configured, which is
// why it is nullable rather than an empty vector (cosine needs a direction).
export const ChunkEmbeddingSchema = Schema.NullOr(Schema.Array(Schema.Finite));

export const ChunkRecordSchema = Schema.Struct({
  anchors: Schema.NonEmptyArray(CitationAnchorSchema),
  chunkId: Schema.NonEmptyString,
  documentId: Schema.NonEmptyString,
  embedding: ChunkEmbeddingSchema,
  namespace: Schema.String,
  provenance: ChunkProvenanceSchema,
  source: SourceRefSchema,
  tags: Schema.Array(Schema.String),
  text: Schema.NonEmptyString,
  title: Schema.String,
  version: DocumentVersionSchema,
});
export type ChunkRecord = typeof ChunkRecordSchema.Type;

export const SearchFiltersSchema = Schema.Struct({
  includeSuperseded: Schema.Boolean,
  pathPrefixes: Schema.Array(Schema.NonEmptyString),
  sourceIds: Schema.Array(Schema.NonEmptyString),
  tags: Schema.Array(Schema.NonEmptyString),
});
export type SearchFilters = typeof SearchFiltersSchema.Type;

// `limitPerChannel` is a positive ask per channel; the app derives it from
// topK and the channel window factor.
export const SearchOptionsSchema = Schema.Struct({
  filters: SearchFiltersSchema,
  limitPerChannel: Schema.Int.check(Schema.isGreaterThan(0)),
  namespace: Schema.String,
  namespaces: Schema.optionalKey(Schema.Array(Schema.String)),
  query: Schema.String,
  queryEmbedding: ChunkEmbeddingSchema,
});
export type SearchOptions = typeof SearchOptionsSchema.Type;

// A channel score is absent when that channel did not rank the chunk; a real
// score is finite, never NaN.
export const RankedCandidateSchema = Schema.Struct({
  bm25Score: Schema.NullOr(Schema.Finite),
  chunk: ChunkRecordSchema,
  vectorScore: Schema.NullOr(Schema.Finite),
});
export type RankedCandidate = typeof RankedCandidateSchema.Type;

export const ChannelResultsSchema = Schema.Struct({
  bm25: Schema.Array(RankedCandidateSchema),
  vector: Schema.Array(RankedCandidateSchema),
});
export type ChannelResults = typeof ChannelResultsSchema.Type;

export const EmbeddingReportSchema = Schema.Struct({
  /** The model queries embed with; the vector channel ranks only its chunks. */
  configuredModel: Schema.NonEmptyString,
  /** Live embedded chunks per stored model tag. */
  storedModels: Schema.Array(
    Schema.Struct({
      chunks: Schema.Natural,
      model: Schema.String,
    })
  ),
});
export type EmbeddingReport = typeof EmbeddingReportSchema.Type;

// Every reason a store boundary can refuse work. Kinds stay distinct so a
// caller can tell a bad request from an unreachable database without reading
// the message.
export const RetrievalStoreErrorKindSchema = Schema.Literals([
  "decode",
  "invalid-input",
  "unavailable",
]);
export type RetrievalStoreErrorKind = typeof RetrievalStoreErrorKindSchema.Type;

export class RetrievalStoreError extends Data.TaggedError(
  "RetrievalStoreError"
)<{
  readonly kind: RetrievalStoreErrorKind;
  readonly message: string;
}> {}

export interface RetrievalStore {
  search: (options: SearchOptions) => Promise<ChannelResults>;
  // Optional query-embedding capability for vector/hybrid modes. Returning
  // null disables the vector channel for that query instead of failing.
  embedQuery?: (query: string) => Promise<number[] | null> | number[] | null;
  /** False when no real embedding model is configured: every search is BM25. */
  vectorSearch?: boolean;
  embeddingReport?: () => Promise<EmbeddingReport>;
  /** Registered sources whose last successful job is older than the freshness budget. */
  sourceStalenessReport?: () => Promise<{
    readonly stale: number;
    readonly sources: number;
  }>;
  /** Readiness: throws when the backing database cannot serve searches. */
  ping?: () => Promise<void>;
}

export { StoreUnavailableError } from "../../src/shared/store-error.ts";
