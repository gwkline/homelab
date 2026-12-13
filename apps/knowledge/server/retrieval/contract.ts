import { z } from "@hono/zod-openapi";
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

// ── The contract, as Effect Schemas ────────────────────────────────────────
// These are the definitions the new HttpApi app decodes with. The Zod mirror
// below stays until that app replaces the Hono one; both read the same
// literal sets so a new error code or source kind cannot land in only one.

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

// ── The Hono/OpenAPI mirror ────────────────────────────────────────────────
// The current app still validates and documents with Zod, so these schemas
// describe the same wire shapes for it. They are deleted with the app in
// KN-23; the Schema definitions above are the source of truth.

export const errorSchema = z
  .object({
    error: z.object({
      code: z.enum(API_ERROR_CODES),
      message: z.string(),
      runId: z.string().nullable(),
    }),
  })
  .describe(
    "Consistent error envelope; runId correlates with the request log line."
  );

export const errorBody = (
  code: ApiErrorCode,
  message: string,
  runId: string | null
): z.infer<typeof errorSchema> => ({ error: { code, message, runId } });

const retrievalModeSchema = z
  .enum(["bm25", "vector", "hybrid"])
  .describe(
    "Retrieval channel(s) to use. hybrid fuses BM25 and vector ranks with RRF."
  );

const channelScoreSchema = z.object({
  rank: z.number().int().min(1),
  score: z.number(),
});

const scoreBreakdownSchema = z
  .object({
    bm25: channelScoreSchema
      .nullable()
      .describe("BM25 channel rank/score; null when the mode did not use it."),
    fused: channelScoreSchema.describe(
      "Final rank after reciprocal rank fusion (or the single channel rank)."
    ),
    vector: channelScoreSchema
      .nullable()
      .describe(
        "Vector channel rank/score; null when the mode did not use it."
      ),
  })
  .describe(
    "Per-channel rank/score breakdown; raw BM25 and cosine scores are not comparable across channels."
  );

const citationAnchorSchema = z.discriminatedUnion("type", [
  z.object({
    end: z.number().int().min(0),
    start: z.number().int().min(0),
    type: z.literal("offset"),
  }),
  z.object({
    type: z.literal("heading"),
    value: z.string().min(1),
  }),
]);

const versionSchema = z.object({
  commit: z
    .string()
    .nullable()
    .describe(
      "Immutable source commit the chunk was produced from; null when the source has no commit."
    ),
  createdAt: z
    .string()
    .describe("When this document version was ingested (ISO-8601)."),
  status: z.enum(VERSION_STATUSES),
  versionId: z.string(),
});

const sourceSchema = z.object({
  kind: z.enum(SOURCE_KINDS),
  path: z
    .string()
    .nullable()
    .describe(
      "Repository or filesystem path of the source; null when meaningless."
    ),
  sourceId: z
    .string()
    .describe(
      "Stable external source identity, independent of document versions."
    ),
  url: z
    .string()
    .nullable()
    .describe("Resolvable source URL; null when the source has none."),
});

const provenanceSchema = z.object({
  ingestedAt: z
    .string()
    .describe("When the producing ingestion event ran (ISO-8601)."),
  ingestionEventId: z
    .string()
    .describe("Ingestion job/event that produced this chunk."),
});

const searchResultSchema = z.object({
  anchors: z
    .array(citationAnchorSchema)
    .min(1)
    .describe(
      "Citation anchors locating the chunk inside the source (offsets and/or headings)."
    ),
  chunkId: z.string(),
  documentId: z.string(),
  namespace: z.string(),
  provenance: provenanceSchema,
  scores: scoreBreakdownSchema,
  source: sourceSchema,
  tags: z.array(z.string()),
  text: z.string().min(1),
  title: z.string(),
  version: versionSchema,
});

export const searchResponseSchema = z.object({
  mode: retrievalModeSchema.describe(
    "Mode actually served: bm25 whenever no embedding model is configured, whatever was requested."
  ),
  namespace: z.string(),
  results: z.array(searchResultSchema).describe("Ranked results, best first."),
  runId: z
    .string()
    .describe("Identifies this retrieval run in logs; safe to cite."),
  topK: z.number().int().min(1),
  totalCandidates: z
    .number()
    .int()
    .min(0)
    .describe("Fused candidates before applying topK."),
});

const searchFiltersSchema = z
  .object({
    includeSuperseded: z
      .boolean()
      .optional()
      .describe(
        "Re-include superseded document versions. Deleted versions are never returned."
      ),
    sourceIds: z
      .array(z.string().min(1))
      .max(50)
      .optional()
      .describe("Restrict to these source identities."),
    tags: z
      .array(z.string().min(1))
      .max(10)
      .optional()
      .describe("Chunk must carry every listed tag."),
  })
  .optional();

// Schemas depend on deployment limits, so they are built per config. The
// Schema is what the new app decodes with; the Zod instance documents and
// validates requests on the current Hono app.
export const buildContract = (config: RetrievalConfig) => {
  const searchRequest = Schema.Struct({
    filters: Schema.optionalKey(
      Schema.Struct({
        includeSuperseded: Schema.optionalKey(Schema.Boolean),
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
  const searchRequestSchema = z.object({
    filters: searchFiltersSchema,
    mode: retrievalModeSchema.optional(),
    namespace: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/u)
      .optional()
      .describe(
        "Namespace/collection to search; defaults to the deployment default."
      ),
    query: z
      .string()
      .min(1)
      .max(config.maxQueryLength)
      .describe(
        "Query text. Leading/trailing whitespace is trimmed; whitespace-only is invalid."
      ),
    topK: z
      .number()
      .int()
      .min(1)
      .max(config.maxTopK)
      .optional()
      .describe(
        `Results to return (1-${config.maxTopK}); defaults to ${config.defaultTopK}.`
      ),
  });
  return { searchRequest, searchRequestSchema };
};

export type SearchRequest = ReturnType<
  typeof buildContract
>["searchRequest"]["Type"];
