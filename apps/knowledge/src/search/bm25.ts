/**
 * BM25 keyword channel over the partial pg_textsearch index on live chunks.
 *
 * pg_textsearch skips partial indexes for the implicit `text <@> 'terms'`
 * form, so the query names the index through `to_bm25query`. `<@>` returns the
 * negative BM25 score (best first), and raw scores are not comparable across
 * queries, so fusion consumes only the 1-based rank.
 *
 * Only live chunks are searched: superseded rows sit outside the partial
 * index, so including them would rank on a corpus the index never saw.
 */

import { Data, Effect, Result, Schema } from "effect";
import { SqlClient } from "effect/sql";

export const BM25_TABLE = "chunks";
export const BM25_COLUMN = "text";
export const BM25_ID_COLUMN = "chunk_id";
export const BM25_INDEX_NAME = "chunks_text_bm25";
export const BM25_TEXT_CONFIG = "english";
export const DEFAULT_NAMESPACE = "default";
export const DEFAULT_BM25_LIMIT = 10;

// The three places a request can stop: a caller value that does not fit its
// schema, a row that does not fit the citation shape, and a statement the
// database rejected. They stay distinct so the retrieval layer can tell a bad
// query from a broken store.
export const Bm25ErrorKindSchema = Schema.Literals([
  "input",
  "decode",
  "query",
]);
export type Bm25ErrorKind = typeof Bm25ErrorKindSchema.Type;

export class Bm25Error extends Data.TaggedError("Bm25Error")<{
  readonly kind: Bm25ErrorKind;
  readonly message: string;
}> {}

const bm25Error = (kind: Bm25ErrorKind, message: string): Bm25Error =>
  new Bm25Error({ kind, message });

// The query is passed to Postgres verbatim; only its emptiness is refused,
// and a string of spaces is as empty as "". The pattern keeps the original
// text (including any surrounding spaces) because tokenization is the
// database's job.
const Bm25QueryText = Schema.String.check(Schema.isPattern(/\S/u));

// The index identity is allow-listed because it is the one value inlined into
// the statement rather than bound; the namespace keeps the grammar the corpus
// has always accepted.
const IndexName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/u)
);
const Namespace = Schema.String.check(Schema.isPattern(/^[\w.-]{1,128}$/u));
const Limit = Schema.Int.check(Schema.isGreaterThan(0));

// An anchor names a span the caller can cite. Offsets are character ranges;
// a heading names the chain the chunk sits under and has no offsets.
const OffsetAnchorSchema = Schema.Struct({
  end: Schema.optionalKey(Schema.Natural),
  start: Schema.optionalKey(Schema.Natural),
  type: Schema.Literal("offset"),
  value: Schema.optionalKey(Schema.NonEmptyString),
});
const HeadingAnchorSchema = Schema.Struct({
  type: Schema.Literal("heading"),
  value: Schema.NonEmptyString,
});
export const Bm25AnchorSchema = Schema.Union([
  OffsetAnchorSchema,
  HeadingAnchorSchema,
]);
export type Bm25Anchor = typeof Bm25AnchorSchema.Type;

// The driver hands `json`/`jsonb` back as an array, while a text column keeps
// the encoded string; both are the same document, so both decode.
const AnchorsSchema = Schema.Union([
  Schema.fromJsonString(Schema.Array(Bm25AnchorSchema)),
  Schema.Array(Bm25AnchorSchema),
]);

const Bm25RowSchema = Schema.Struct({
  anchors: AnchorsSchema,
  chunk_id: Schema.NonEmptyString,
  document_id: Schema.NonEmptyString,
  namespace: Schema.NonEmptyString,
  score: Schema.Finite,
  text: Schema.optional(Schema.NullOr(Schema.String)),
  version_id: Schema.NonEmptyString,
});

const Bm25SearchOptionsSchema = Schema.Struct({
  indexName: Schema.optional(IndexName),
  limit: Schema.optional(Limit),
  namespace: Schema.optional(Namespace),
  namespaces: Schema.optional(Schema.Array(Schema.String)),
  pathPrefixes: Schema.optional(Schema.Array(Schema.NonEmptyString)),
});
export type Bm25SearchOptions = typeof Bm25SearchOptionsSchema.Type;

/** A statement before it reaches the driver. */
export interface Bm25SearchQuery {
  readonly params: readonly unknown[];
  readonly text: string;
}

/** `score` is the raw negative BM25 value (lower is better); `rank` is 1-based. */
export interface Bm25Hit {
  readonly anchors: readonly Bm25Anchor[];
  readonly chunkId: string;
  readonly documentId: string;
  readonly namespace: string;
  readonly rank: number;
  readonly score: number;
  readonly text: string;
  readonly versionId: string;
}

const decodeQueryText = Schema.decodeUnknownResult(Bm25QueryText);
const decodeOptions = Schema.decodeUnknownResult(Bm25SearchOptionsSchema);
const decodeRows = Schema.decodeUnknownResult(Schema.Array(Bm25RowSchema));

const toBm25Error =
  (kind: Bm25ErrorKind) =>
  (issue: { readonly message: string }): Bm25Error =>
    bm25Error(kind, issue.message);

/** The input and its defaults, decoded once so the builder sees typed values. */
export const buildBm25SearchQuery = (
  query: string,
  options: Bm25SearchOptions = {}
): Effect.Effect<Bm25SearchQuery, Bm25Error> =>
  Effect.gen(function* build() {
    const text = yield* Effect.fromResult(
      Result.mapError(decodeQueryText(query), toBm25Error("input"))
    );
    const decoded = yield* Effect.fromResult(
      Result.mapError(decodeOptions(options), toBm25Error("input"))
    );
    const indexName = decoded.indexName ?? BM25_INDEX_NAME;
    const namespace = decoded.namespace ?? DEFAULT_NAMESPACE;
    const namespaces = decoded.namespaces ?? [namespace];
    const limit = decoded.limit ?? DEFAULT_BM25_LIMIT;
    const pathPrefixes = decoded.pathPrefixes ?? [];
    // `to_bm25query` resolves the index as an identity, so the allow-listed
    // name is inlined; the query, namespace and limit stay bind parameters.
    const scored = `"${BM25_COLUMN}" <@> to_bm25query($1, '${indexName}')`;
    return {
      params: [text, namespaces, limit, pathPrefixes],
      text: `SELECT "${BM25_ID_COLUMN}", "document_id", "version_id", "namespace", "${BM25_COLUMN}", "anchors", (${scored}) AS score
FROM "${BM25_TABLE}"
WHERE (cardinality($2::text[]) = 0 OR "namespace" = ANY($2))
  AND "valid_to" IS NULL
  AND (cardinality($4::text[]) = 0 OR EXISTS (
    SELECT 1 FROM document d
    WHERE d.id = "${BM25_TABLE}"."document_id"
      AND EXISTS (
        SELECT 1 FROM unnest($4::text[]) AS prefix
        WHERE d.external_id = prefix OR d.external_id LIKE prefix || '/%'
      )
  ))
ORDER BY (${scored}) ASC
LIMIT $3`,
    };
  });

/** Rows become the citation contract with 1-based ranks; a bad row fails. */
export const parseBm25Rows = (
  rows: readonly Record<string, unknown>[]
): Effect.Effect<readonly Bm25Hit[], Bm25Error> =>
  Effect.gen(function* parse() {
    const decoded = yield* Effect.fromResult(
      Result.mapError(decodeRows(rows), toBm25Error("decode"))
    );
    return decoded.map((row, position) => ({
      anchors: row.anchors,
      chunkId: row.chunk_id,
      documentId: row.document_id,
      namespace: row.namespace,
      rank: position + 1,
      score: row.score,
      text: row.text ?? "",
      versionId: row.version_id,
    }));
  });

const queryFailure = (error: { readonly message: string }): Bm25Error =>
  bm25Error("query", error.message);

const runBm25Query = (
  built: Bm25SearchQuery
): Effect.Effect<
  readonly Record<string, unknown>[],
  Bm25Error,
  SqlClient.SqlClient
> =>
  Effect.gen(function* query() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.unsafe<Record<string, unknown>>(built.text, built.params);
  }).pipe(
    // `unsafe` fails only with the driver's typed error, so the mapping is
    // total: the boundary exposes one query failure kind, not SqlError.
    Effect.mapError(queryFailure)
  );

/** Search the live chunks in one namespace; `rank` is the fused channel's key. */
export const searchBm25 = (
  query: string,
  options: Bm25SearchOptions = {}
): Effect.Effect<readonly Bm25Hit[], Bm25Error, SqlClient.SqlClient> =>
  Effect.gen(function* search() {
    const built = yield* buildBm25SearchQuery(query, options);
    const rows = yield* runBm25Query(built);
    return yield* parseBm25Rows(rows);
  });
