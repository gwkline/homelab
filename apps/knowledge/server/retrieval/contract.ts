import { Schema } from "effect";

import { RetrievalModeSchema } from "./config.ts";
import type { RetrievalConfig } from "./config.ts";

const API_ERROR_CODES = [
  "invalid_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "internal_error",
  "store_unavailable",
  "timeout",
] as const;
const SOURCE_KINDS = ["github", "file", "url", "web", "git", "note"] as const;
const VERSION_STATUSES = ["current", "superseded"] as const;

export const ApiErrorCodeSchema = Schema.Literals(API_ERROR_CODES);
export type ApiErrorCode = typeof ApiErrorCodeSchema.Type;

export const ApiErrorSchema = Schema.Struct({
  error: Schema.Struct({
    code: ApiErrorCodeSchema,
    message: Schema.String,
    runId: Schema.NullOr(Schema.String),
  }),
});
export type ApiError = typeof ApiErrorSchema.Type;

const ChannelScoreSchema = Schema.Struct({
  rank: Schema.Int.check(Schema.isGreaterThan(0)),
  score: Schema.Finite,
});

const ScoreBreakdownSchema = Schema.Struct({
  bm25: Schema.NullOr(ChannelScoreSchema),
  fused: ChannelScoreSchema,
  vector: Schema.NullOr(ChannelScoreSchema),
});

const CitationAnchorSchema = Schema.Union([
  Schema.Struct({
    end: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    start: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    type: Schema.Literal("offset"),
  }),
  Schema.Struct({
    type: Schema.Literal("heading"),
    value: Schema.NonEmptyString,
  }),
]);
export type CitationAnchor = typeof CitationAnchorSchema.Type;

const DocumentVersionSchema = Schema.Struct({
  commit: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  status: Schema.Literals(VERSION_STATUSES),
  versionId: Schema.NonEmptyString,
});

const SourceRefSchema = Schema.Struct({
  kind: Schema.Literals(SOURCE_KINDS),
  path: Schema.NullOr(Schema.String),
  sourceId: Schema.NonEmptyString,
  url: Schema.NullOr(Schema.String),
});

const ProvenanceSchema = Schema.Struct({
  ingestedAt: Schema.String,
  ingestionEventId: Schema.NonEmptyString,
});

export const SearchResultSchema = Schema.Struct({
  anchors: Schema.NonEmptyArray(CitationAnchorSchema),
  chunkId: Schema.NonEmptyString,
  documentId: Schema.NonEmptyString,
  namespace: Schema.String,
  provenance: ProvenanceSchema,
  scores: ScoreBreakdownSchema,
  source: SourceRefSchema,
  tags: Schema.Array(Schema.String),
  text: Schema.NonEmptyString,
  title: Schema.String,
  version: DocumentVersionSchema,
});
export type SearchResult = typeof SearchResultSchema.Type;

export const SearchResponseSchema = Schema.Struct({
  mode: RetrievalModeSchema,
  namespace: Schema.String,
  results: Schema.Array(SearchResultSchema),
  runId: Schema.String,
  topK: Schema.Int.check(Schema.isGreaterThan(0)),
  totalCandidates: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type SearchResponse = typeof SearchResponseSchema.Type;

// Request limits are deployment-specific.
export const buildContract = (config: RetrievalConfig) => {
  const searchRequest = Schema.Struct({
    filters: Schema.optionalKey(
      Schema.Struct({
        includeSuperseded: Schema.optionalKey(Schema.Boolean),
        pathPrefixes: Schema.optionalKey(
          Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(20))
        ),
        sourceIds: Schema.optionalKey(
          Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(50))
        ),
        tags: Schema.optionalKey(
          Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(10))
        ),
      })
    ),
    mode: Schema.optionalKey(RetrievalModeSchema),
    namespace: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u))
    ),
    namespaces: Schema.optionalKey(
      Schema.Array(
        Schema.String.check(
          Schema.isPattern(/^(?:\*|(?<namespace>[a-z0-9][a-z0-9-]{0,63}))$/u)
        )
      ).check(Schema.isMinLength(1), Schema.isMaxLength(20))
    ),
    query: Schema.NonEmptyString.check(
      Schema.isMaxLength(config.maxQueryLength)
    ),
    topK: Schema.optionalKey(
      Schema.Int.check(
        Schema.isGreaterThan(0),
        Schema.isLessThanOrEqualTo(config.maxTopK)
      )
    ),
  });
  return { searchRequest };
};

export type SearchRequest = ReturnType<
  typeof buildContract
>["searchRequest"]["Type"];
