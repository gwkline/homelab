import { Data, Effect, Result, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";

/**
 * Semantic retrieval over a partial HNSW index on `vector(384)` cosine
 * embeddings (ADR-002 D6). Rows embedded under another model, or not at all,
 * are never mixed into results; `countChunksNeedingBackfill` reports them.
 *
 * Every value crossing this boundary is decoded with `Schema`, so a malformed
 * embedding, option or database row becomes a `PgvectorError` kind rather
 * than a thrown error or a silently wrong ranking.
 */

export const PGVECTOR_TABLE = "chunks";
export const EMBEDDING_MODEL = "BAAI/bge-small-en-v1.5";
export const EMBEDDING_DIMENSIONS = 384;
export const EMBEDDING_METRIC = "cosine";
export const HNSW_OPERATOR_CLASS = "vector_cosine_ops";
export const DISTANCE_OPERATOR = "<=>";
export const DEFAULT_NAMESPACE = "default";
/** pgvector's built-in `hnsw.ef_search` default, pinned explicitly per query. */
export const DEFAULT_EF_SEARCH = 40;
export const DEFAULT_VECTOR_LIMIT = 10;

export const PGVECTOR_EXACT_SCAN_GUARD = "SET LOCAL enable_indexscan = off";

// Namespaces become SQL parameters, not identifiers, but the same pattern is
// also used by ingest to name the writer's namespace. Keeping one grammar
// here means a stored and a queried namespace cannot disagree.
const NAMESPACE_PATTERN = /^[\w.-]{1,128}$/u;
const MODEL_PATTERN = /^[\w./-]{1,128}$/u;

export const CitationAnchorTypeSchema = Schema.Literals(["offset", "heading"]);
export type CitationAnchorType = typeof CitationAnchorTypeSchema.Type;

export const CitationAnchorSchema = Schema.Struct({
  // Offsets are character ranges and headings are slices of the source, so
  // neither can be negative or fractional.
  end: Schema.optional(Schema.Natural),
  start: Schema.optional(Schema.Natural),
  type: CitationAnchorTypeSchema,
  value: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
});
export type CitationAnchor = typeof CitationAnchorSchema.Type;

export interface PgvectorHit {
  readonly anchors: readonly CitationAnchor[];
  readonly chunkId: string;
  /** Cosine distance: lower is better. */
  readonly distance: number;
  readonly documentId: string;
  readonly namespace: string;
  readonly rank: number;
  readonly text: string;
  readonly versionId: string;
}

export interface PgvectorSearchQuery {
  readonly text: string;
  readonly params: readonly unknown[];
}

const PgvectorSearchOptionsSchema = Schema.Struct({
  /** `hnsw.ef_search`; ignored by the exact path. */
  efSearch: Schema.optional(Schema.Number),
  embeddingModel: Schema.optional(Schema.String),
  /** The partial HNSW index covers only live chunks, so this scans sequentially. */
  includeSuperseded: Schema.optional(Schema.Boolean),
  limit: Schema.optional(Schema.Number),
  namespace: Schema.optional(Schema.String),
  namespaces: Schema.optional(Schema.Array(Schema.String)),
  pathPrefixes: Schema.optional(Schema.Array(Schema.String)),
});
export type PgvectorSearchOptions = typeof PgvectorSearchOptionsSchema.Type;

/** Retrieval only sees `ready` rows; the other buckets explain empty results. */
export interface PgvectorBackfillCounts {
  readonly embeddingModel: string;
  /** Embedded under a different model, or untagged. */
  readonly modelMismatch: number;
  readonly missingEmbedding: number;
  readonly namespace: string;
  readonly ready: number;
  readonly total: number;
}

export interface EmbeddingModelCount {
  readonly chunks: number;
  readonly model: string;
}

// Every reason this boundary can refuse a request. Kinds stay distinct so a
// caller can tell a bad embedding from an unreadable row without matching the
// human-readable message.
export const PgvectorErrorKindSchema = Schema.Literals([
  "invalid-anchors",
  "invalid-count",
  "invalid-ef-search",
  "invalid-embedding",
  "invalid-limit",
  "invalid-model",
  "invalid-namespace",
  "invalid-options",
  "invalid-row",
]);
export type PgvectorErrorKind = typeof PgvectorErrorKindSchema.Type;

export class PgvectorError extends Data.TaggedError("PgvectorError")<{
  readonly kind: PgvectorErrorKind;
  readonly message: string;
}> {}

const pgvectorError = (
  kind: PgvectorErrorKind,
  message: string
): PgvectorError => new PgvectorError({ kind, message });

const decodeAt = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  input: unknown,
  kind: PgvectorErrorKind,
  describe: (issue: Schema.SchemaError) => string
): Effect.Effect<S["Type"], PgvectorError> =>
  Effect.fromResult(
    Result.mapError(Schema.decodeUnknownResult(schema)(input), (issue) =>
      pgvectorError(kind, describe(issue))
    )
  );

const NonEmptyString = Schema.String.check(Schema.isMinLength(1));

// `count(*)` may arrive as a string from node-postgres or a bigint from the
// Effect driver. Safe bigints are normalized before decoding.
const CountValueSchema = Schema.Union([
  Schema.Natural,
  Schema.FiniteFromString,
]);

// PostgreSQL's text protocol sends float8 as a string; the binary protocol
// sends a number. Accept the encoding, not one driver's accident.
const DistanceSchema = Schema.Union([Schema.Finite, Schema.FiniteFromString]);

const AnchorsSchema = Schema.Union([
  Schema.Array(CitationAnchorSchema),
  Schema.fromJsonString(Schema.Array(CitationAnchorSchema)),
]);

const PgvectorRowSchema = Schema.Struct({
  anchors: Schema.Unknown,
  chunk_id: NonEmptyString,
  distance: DistanceSchema,
  document_id: NonEmptyString,
  namespace: NonEmptyString,
  text: Schema.optional(Schema.String),
  version_id: NonEmptyString,
});

const validateNamespace = (
  namespace: string | undefined
): Effect.Effect<string, PgvectorError> => {
  const value = namespace ?? DEFAULT_NAMESPACE;
  if (!NAMESPACE_PATTERN.test(value)) {
    return Effect.fail(
      pgvectorError(
        "invalid-namespace",
        `pgvector: invalid namespace ${JSON.stringify(value)}`
      )
    );
  }
  return Effect.succeed(value);
};

const validateModel = (
  model: string | undefined
): Effect.Effect<string, PgvectorError> => {
  const value = model ?? EMBEDDING_MODEL;
  if (!MODEL_PATTERN.test(value)) {
    return Effect.fail(
      pgvectorError(
        "invalid-model",
        `pgvector: invalid embedding model ${JSON.stringify(value)}`
      )
    );
  }
  return Effect.succeed(value);
};

const validateLimit = (
  limit: number | undefined
): Effect.Effect<number, PgvectorError> => {
  const value = limit ?? DEFAULT_VECTOR_LIMIT;
  if (!Number.isInteger(value) || value < 1) {
    return Effect.fail(
      pgvectorError(
        "invalid-limit",
        `pgvector: limit must be an integer >= 1, got ${limit}`
      )
    );
  }
  return Effect.succeed(value);
};

const validateEfSearch = (
  efSearch: number | undefined
): Effect.Effect<number, PgvectorError> => {
  const value = efSearch ?? DEFAULT_EF_SEARCH;
  if (!Number.isInteger(value) || value < 1) {
    return Effect.fail(
      pgvectorError(
        "invalid-ef-search",
        `pgvector: efSearch must be an integer >= 1, got ${efSearch}`
      )
    );
  }
  return Effect.succeed(value);
};

const QueryEmbeddingSchema = Schema.Array(Schema.Finite).check(
  Schema.isMinLength(1)
);

/**
 * A query vector must be finite, non-empty, the width the chunks were indexed
 * at, and not the zero vector (cosine distance is undefined there).
 */
export const validateQueryEmbedding = (
  queryEmbedding: unknown,
  dimensions: number = EMBEDDING_DIMENSIONS
): Effect.Effect<readonly number[], PgvectorError> =>
  Effect.gen(function* validate() {
    const embedding = yield* decodeAt(
      QueryEmbeddingSchema,
      queryEmbedding,
      "invalid-embedding",
      () =>
        "pgvector: query embedding is required (a non-empty array of finite numbers)"
    );
    if (embedding.length !== dimensions) {
      return yield* pgvectorError(
        "invalid-embedding",
        `pgvector: query embedding has ${embedding.length} dimensions, expected ${dimensions} (${EMBEDDING_MODEL}); re-embed the query with the model the chunks were indexed under`
      );
    }
    let sumOfSquares = 0;
    for (const value of embedding) {
      sumOfSquares += value * value;
    }
    if (sumOfSquares === 0) {
      return yield* pgvectorError(
        "invalid-embedding",
        "pgvector: query embedding is a zero vector; cosine distance is undefined — re-embed the query"
      );
    }
    return embedding;
  });

export const toPgvectorLiteral = (embedding: readonly number[]): string =>
  `[${embedding.map(String).join(",")}]`;

export const buildPgvectorSearchQuery = (
  queryEmbedding: unknown,
  options: PgvectorSearchOptions = {}
): Effect.Effect<PgvectorSearchQuery, PgvectorError> =>
  Effect.gen(function* build() {
    const decodedOptions = yield* decodeAt(
      PgvectorSearchOptionsSchema,
      options,
      "invalid-options",
      (issue) => `pgvector: invalid search options: ${issue.message}`
    );
    const embedding = yield* validateQueryEmbedding(queryEmbedding);
    const namespace = yield* validateNamespace(decodedOptions.namespace);
    const model = yield* validateModel(decodedOptions.embeddingModel);
    const limit = yield* validateLimit(decodedOptions.limit);
    const literal = toPgvectorLiteral(embedding);
    const activeOnly = decodedOptions.includeSuperseded !== true;
    const pathPrefixes = decodedOptions.pathPrefixes ?? [];
    const namespaces = decodedOptions.namespaces ?? [namespace];
    const params: readonly unknown[] = [
      literal,
      namespaces,
      model,
      limit,
      pathPrefixes,
    ];
    const text = `SELECT "chunk_id", "document_id", "version_id", "namespace", "text", "anchors", ("embedding" ${DISTANCE_OPERATOR} $1::vector) AS distance
FROM "${PGVECTOR_TABLE}"
WHERE (cardinality($2::text[]) = 0 OR "namespace" = ANY($2))
  AND "embedding_model" = $3
  AND "embedding" IS NOT NULL${
    activeOnly
      ? `
  AND "valid_to" IS NULL`
      : ""
  }
  AND (cardinality($5::text[]) = 0 OR EXISTS (
    SELECT 1 FROM document d
    WHERE d.id = "${PGVECTOR_TABLE}"."document_id"
      AND EXISTS (
        SELECT 1 FROM unnest($5::text[]) AS prefix
        WHERE d.external_id = prefix OR d.external_id LIKE prefix || '/%'
      )
  ))
ORDER BY "embedding" ${DISTANCE_OPERATOR} $1::vector ASC
LIMIT $4`;
    return { params, text };
  });

/** `SET` cannot take bind parameters, so the validated value is inlined. */
export const buildEfSearchStatement = (
  efSearch: number | undefined
): Effect.Effect<string, PgvectorError> =>
  Effect.map(
    validateEfSearch(efSearch),
    (value) => `SET LOCAL hnsw.ef_search = ${value}`
  );

/** Malformed anchors are an issue rather than an unciteable chunk. */
export const parseAnchors = (
  raw: unknown,
  context: string
): Effect.Effect<readonly CitationAnchor[], PgvectorError> =>
  Effect.map(
    decodeAt(
      AnchorsSchema,
      raw,
      "invalid-anchors",
      (issue) =>
        `${context}: anchors must be a JSON array of offset or heading anchors (${issue.message})`
    ),
    (anchors) => anchors
  );

const decodeCount = (
  value: unknown,
  context: string
): Effect.Effect<number, PgvectorError> =>
  Effect.gen(function* count() {
    const normalized =
      typeof value === "bigint" &&
      value >= 0n &&
      value <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(value)
        : value;
    const parsed = yield* decodeAt(
      CountValueSchema,
      normalized,
      "invalid-count",
      () => `${context} is not a non-negative integer count`
    );
    if (!Number.isInteger(parsed) || parsed < 0) {
      return yield* pgvectorError(
        "invalid-count",
        `${context} is not a non-negative integer count`
      );
    }
    return parsed;
  });

export const parsePgvectorRows = (
  rows: readonly Record<string, unknown>[]
): Effect.Effect<readonly PgvectorHit[], PgvectorError> =>
  Effect.all(
    rows.map((row, position) =>
      Effect.gen(function* parseRow() {
        const context = `pgvector: row ${position}`;
        const decoded = yield* decodeAt(
          PgvectorRowSchema,
          row,
          "invalid-row",
          (issue) => `${context} is not a readable chunk row (${issue.message})`
        );
        const anchors = yield* parseAnchors(
          decoded.anchors,
          `${context} (${decoded.chunk_id})`
        );
        return {
          anchors,
          chunkId: decoded.chunk_id,
          distance: decoded.distance,
          documentId: decoded.document_id,
          namespace: decoded.namespace,
          rank: position + 1,
          text: decoded.text ?? "",
          versionId: decoded.version_id,
        };
      })
    )
  );

const runVectorQuery = (
  prelude: string,
  built: PgvectorSearchQuery
): Effect.Effect<
  readonly PgvectorHit[],
  PgvectorError | SqlError,
  SqlClient.SqlClient
> =>
  Effect.gen(function* run() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* query() {
        yield* sql.unsafe(prelude);
        const rows = yield* sql.unsafe<Record<string, unknown>>(
          built.text,
          built.params
        );
        return yield* parsePgvectorRows(rows);
      })
    );
  });

/** HNSW search; `efSearch` is `SET LOCAL`, scoped to its own transaction. */
export const searchPgvector = (
  queryEmbedding: unknown,
  options: PgvectorSearchOptions = {}
): Effect.Effect<
  readonly PgvectorHit[],
  PgvectorError | SqlError,
  SqlClient.SqlClient
> =>
  Effect.gen(function* search() {
    const built = yield* buildPgvectorSearchQuery(queryEmbedding, options);
    const efSearch = yield* buildEfSearchStatement(options.efSearch);
    return yield* runVectorQuery(efSearch, built);
  });

/** Same query forced to a sequential scan: the ground truth for `hnswRecall`. */
export const searchPgvectorExact = (
  queryEmbedding: unknown,
  options: PgvectorSearchOptions = {}
): Effect.Effect<
  readonly PgvectorHit[],
  PgvectorError | SqlError,
  SqlClient.SqlClient
> =>
  Effect.gen(function* search() {
    const built = yield* buildPgvectorSearchQuery(queryEmbedding, options);
    return yield* runVectorQuery(PGVECTOR_EXACT_SCAN_GUARD, built);
  });

/** |approximate ∩ exact| / |exact|; an empty exact list is vacuously 1. */
export const hnswRecall = (
  approximate: readonly string[],
  exact: readonly string[]
): number => {
  const truth = new Set(exact);
  if (truth.size === 0) {
    return 1;
  }
  const found = new Set<string>();
  for (const chunkId of approximate) {
    if (truth.has(chunkId)) {
      found.add(chunkId);
    }
  }
  return found.size / truth.size;
};

export const buildBackfillCountQuery = (
  namespace: string,
  embeddingModel: string = EMBEDDING_MODEL
): Effect.Effect<PgvectorSearchQuery, PgvectorError> =>
  Effect.gen(function* build() {
    const validNamespace = yield* validateNamespace(namespace);
    const validModel = yield* validateModel(embeddingModel);
    return {
      params: [validNamespace, validModel],
      text: `SELECT count(*) AS total,
  count(*) FILTER (WHERE "embedding" IS NULL) AS missing_embedding,
  count(*) FILTER (WHERE "embedding" IS NOT NULL AND ("embedding_model" IS NULL OR "embedding_model" <> $2)) AS model_mismatch,
  count(*) FILTER (WHERE "embedding" IS NOT NULL AND "embedding_model" = $2) AS ready
FROM "${PGVECTOR_TABLE}"
WHERE "namespace" = $1`,
    };
  });

export const parseBackfillCounts = (
  namespace: string,
  embeddingModel: string,
  row: Record<string, unknown>
): Effect.Effect<PgvectorBackfillCounts, PgvectorError> =>
  Effect.gen(function* parse() {
    const missingEmbedding = yield* decodeCount(
      row["missing_embedding"],
      "missing_embedding"
    );
    const modelMismatch = yield* decodeCount(
      row["model_mismatch"],
      "model_mismatch"
    );
    const ready = yield* decodeCount(row["ready"], "ready");
    const total = yield* decodeCount(row["total"], "total");
    return {
      embeddingModel,
      missingEmbedding,
      modelMismatch,
      namespace,
      ready,
      total,
    };
  });

/** Live embedded chunks per stored model tag, across namespaces. */
export const EMBEDDING_MODEL_COUNT_SQL = `SELECT "embedding_model" AS model, count(*) AS chunks
FROM "${PGVECTOR_TABLE}"
WHERE "embedding" IS NOT NULL AND "valid_to" IS NULL
GROUP BY "embedding_model"
ORDER BY "embedding_model"`;

export const parseEmbeddingModelCounts = (
  rows: readonly Record<string, unknown>[]
): Effect.Effect<readonly EmbeddingModelCount[], PgvectorError> =>
  Effect.all(
    rows.map((row) =>
      Effect.gen(function* parseModel() {
        const chunks = yield* decodeCount(row["chunks"], "chunks");
        const { model } = row;
        return {
          chunks,
          model: typeof model === "string" ? model : "untagged",
        };
      })
    )
  );

export const countChunksNeedingBackfill = (
  namespace: string,
  embeddingModel: string = EMBEDDING_MODEL
): Effect.Effect<
  PgvectorBackfillCounts,
  PgvectorError | SqlError,
  SqlClient.SqlClient
> =>
  Effect.gen(function* count() {
    const built = yield* buildBackfillCountQuery(namespace, embeddingModel);
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql.unsafe<Record<string, unknown>>(
      built.text,
      built.params
    );
    const [row] = rows;
    if (row === undefined) {
      return yield* pgvectorError(
        "invalid-row",
        "pgvector: backfill count query returned no rows"
      );
    }
    return yield* parseBackfillCounts(namespace, embeddingModel, row);
  });
