/**
 * Postgres `RetrievalStore`: the BM25 and vector channels from
 * `src/search/` over the shared `chunks` table, fused by the caller.
 * Citations join live `document` rows, so a tombstoned document drops out of
 * both channels before fusion (ADR-002 D8). The vector channel filters on the
 * embedding model tag so generations never mix (ADR-002 D6).
 *
 * knowledge-ingest owns the schema. Until it has applied
 * `KNOWLEDGE_SCHEMA_VERSION`, search and readiness fail as unavailable.
 *
 * `source.sourceId` is the version-independent `document.id`;
 * `provenance.ingestionEventId` is the cited `document_version.id`. `tags`
 * are always empty and `version.commit` is null: the schema stores neither.
 */

import { Effect, Schema } from "effect";
import type { Pool } from "pg";

import {
  embeddingVectorProblem,
  isFakeEmbeddingProvider,
} from "../../src/embed/providers.ts";
import type { EmbeddingProvider } from "../../src/embed/providers.ts";
import {
  KNOWLEDGE_SCHEMA_VERSION,
  readSchemaVersionWith,
} from "../../src/schema/index.ts";
import { buildBm25SearchQuery, parseBm25Rows } from "../../src/search/bm25.ts";
import {
  EMBEDDING_MODEL_COUNT_SQL,
  buildPgvectorSearchQuery,
  parseAnchors,
  parseEmbeddingModelCounts,
  parsePgvectorRows,
} from "../../src/search/pgvector.ts";
import type { CitationAnchor, PgvectorHit } from "../../src/search/pgvector.ts";
import type {
  ChannelResults,
  ChunkRecord,
  DocumentVersion,
  EmbeddingReport,
  RankedCandidate,
  RetrievalStore,
  SearchOptions,
  SourceKind,
} from "./store.ts";
import { RetrievalStoreError, StoreUnavailableError } from "./store.ts";

/** Document source label → contract source kind. */
const contractSourceKind = (sourceLabel: string): SourceKind => {
  if (sourceLabel === "git") {
    return "git";
  }
  if (sourceLabel === "url" || sourceLabel === "web") {
    return "url";
  }
  if (sourceLabel === "note") {
    return "note";
  }
  return "file";
};

// The join's timestamps arrive as Date from the driver or as text from the
// wire fake; both are the same reading, so both decode.
const TimestampSchema = Schema.Union([Schema.Date, Schema.String]);

const MetadataRowSchema = Schema.Struct({
  anchors: Schema.Unknown,
  chunk_id: Schema.NonEmptyString,
  created_at: TimestampSchema,
  document_id: Schema.NonEmptyString,
  external_id: Schema.NonEmptyString,
  namespace: Schema.String,
  source: Schema.String,
  text: Schema.NonEmptyString,
  title: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  valid_to: Schema.NullOr(TimestampSchema),
  version_row_id: Schema.NonEmptyString,
});

const decodeMetadata = Schema.decodeUnknownSync(
  Schema.Array(MetadataRowSchema)
);

const iso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : value;

// Anchor provenance is mandatory: a chunk the join returns without an anchor
// cannot be cited, so it is a decode issue rather than a silently unciteable
// result. The tuple return is what `ChunkRecord` requires.
const nonEmptyAnchors = (
  anchors: readonly CitationAnchor[],
  context: string
): readonly [CitationAnchor, ...CitationAnchor[]] => {
  const [first, ...rest] = anchors;
  if (first === undefined) {
    throw new RetrievalStoreError({
      kind: "decode",
      message: `${context}: chunk has no citation anchors`,
    });
  }
  return [first, ...rest];
};

export interface PgStoreOptions {
  /** Query-embedding provider. Its `model` is also the vector channel's model filter. */
  provider: EmbeddingProvider;
}

/** Citation join; enforces live documents and the source filter before fusion. */
const buildMetadataQuery = (
  chunkIds: string[],
  sourceIds: readonly string[]
): { params: unknown[]; text: string } => ({
  params: [chunkIds, sourceIds],
  text: `SELECT c.chunk_id, c.document_id, c.namespace, c.text, c.anchors,
       c.valid_to, d.title, d.url, d.source, d.external_id,
       v.id AS version_row_id, v.created_at
FROM chunks c
JOIN document d ON d.id = c.document_id
JOIN document_version v ON v.id = c.version_id
WHERE c.chunk_id = ANY($1::text[])
  AND d.deleted_at IS NULL
  AND (cardinality($2::text[]) = 0 OR d.id = ANY($2))`,
});

export class PgRetrievalStore implements RetrievalStore {
  private readonly pool: Pool;
  private readonly provider: EmbeddingProvider;
  private schemaReady = false;
  readonly vectorSearch: boolean;

  constructor(pool: Pool, options: PgStoreOptions) {
    this.pool = pool;
    this.provider = options.provider;
    // Fake vectors carry no meaning; ranking by them only adds noise.
    this.vectorSearch = !isFakeEmbeddingProvider(this.provider);
  }

  /** Embed the query; a provider failure disables the vector channel instead of failing the search. */
  async embedQuery(query: string): Promise<number[] | null> {
    try {
      const [vector] = await Effect.runPromise(this.provider.embed([query]));
      if (vector === undefined) {
        return null;
      }
      const problem = embeddingVectorProblem(vector, this.provider.dimensions);
      return problem === null ? [...vector] : null;
    } catch {
      return null;
    }
  }

  /** Once the schema is current it stays current, so only misses re-check. */
  private async assertSchemaReady(): Promise<void> {
    if (this.schemaReady) {
      return;
    }
    const version = await Effect.runPromise(
      readSchemaVersionWith((text) =>
        Effect.tryPromise({
          catch: (cause) => cause,
          try: async () => {
            const { rows } =
              await this.pool.query<Record<string, unknown>>(text);
            return rows;
          },
        })
      )
    );
    if (version < KNOWLEDGE_SCHEMA_VERSION) {
      throw new StoreUnavailableError({
        message: `knowledge schema is at version ${version}, this build needs ${KNOWLEDGE_SCHEMA_VERSION}; knowledge-ingest applies migrations`,
      });
    }
    this.schemaReady = true;
  }

  async search(options: SearchOptions): Promise<ChannelResults> {
    // The schema has no tags, so a tag filter matches nothing.
    if (options.filters.tags.length > 0) {
      return { bm25: [], vector: [] };
    }
    try {
      await this.assertSchemaReady();
      const { includeSuperseded } = options.filters;
      const bm25 = Effect.runSync(
        buildBm25SearchQuery(options.query, {
          limit: options.limitPerChannel,
          namespace: options.namespace,
        })
      );
      const bm25Result = await this.pool.query<Record<string, unknown>>(
        bm25.text,
        [...bm25.params]
      );
      const bm25Hits = Effect.runSync(parseBm25Rows(bm25Result.rows));

      let vectorHits: readonly PgvectorHit[] = [];
      if (options.queryEmbedding !== null) {
        const vector = Effect.runSync(
          buildPgvectorSearchQuery(options.queryEmbedding, {
            embeddingModel: this.provider.model,
            includeSuperseded,
            limit: options.limitPerChannel,
            namespace: options.namespace,
          })
        );
        const vectorResult = await this.pool.query<Record<string, unknown>>(
          vector.text,
          [...vector.params]
        );
        vectorHits = Effect.runSync(parsePgvectorRows(vectorResult.rows));
      }

      const candidates = new Map<string, { bm25?: number; vector?: number }>();
      for (const hit of bm25Hits) {
        // `<@>` returns the NEGative BM25 score; the contract reports BM25.
        candidates.set(hit.chunkId, { bm25: -hit.score });
      }
      for (const hit of vectorHits) {
        const existing = candidates.get(hit.chunkId) ?? {};
        // Cosine similarity: 1 - cosine distance.
        candidates.set(hit.chunkId, { ...existing, vector: 1 - hit.distance });
      }

      const ids = [...candidates.keys()];
      const metadataQuery = buildMetadataQuery(ids, options.filters.sourceIds);
      const metadata = await this.pool.query<Record<string, unknown>>(
        metadataQuery.text,
        metadataQuery.params
      );
      const rows = decodeMetadata(metadata.rows);
      const byChunkId = new Map<string, ChunkRecord>();
      for (const [index, row] of rows.entries()) {
        const context = `pg-store: citation row ${index}`;
        const anchors = Effect.runSync(
          parseAnchors(row.anchors, `${context} (${row.chunk_id})`)
        );
        const createdAt = iso(row.created_at);
        const version: DocumentVersion = {
          commit: null,
          createdAt,
          status: row.valid_to === null ? "current" : "superseded",
          versionId: row.version_row_id,
        };
        byChunkId.set(row.chunk_id, {
          anchors: nonEmptyAnchors(anchors, context),
          chunkId: row.chunk_id,
          documentId: row.document_id,
          embedding: null,
          namespace: row.namespace,
          provenance: {
            ingestedAt: createdAt,
            ingestionEventId: row.version_row_id,
          },
          source: {
            kind: contractSourceKind(row.source),
            path: row.external_id,
            sourceId: row.document_id,
            url: row.url,
          },
          tags: [],
          text: row.text,
          title:
            row.title !== null && row.title.length > 0
              ? row.title
              : row.external_id,
          version,
        });
      }

      const toCandidate = (
        chunkId: string,
        channel: "bm25" | "vector"
      ): RankedCandidate | null => {
        const chunk = byChunkId.get(chunkId);
        const scores = candidates.get(chunkId);
        if (chunk === undefined || scores === undefined) {
          return null;
        }
        return {
          bm25Score: channel === "bm25" ? (scores.bm25 ?? null) : null,
          chunk,
          vectorScore: channel === "vector" ? (scores.vector ?? null) : null,
        };
      };

      const bm25Candidates = bm25Hits
        .map((hit) => toCandidate(hit.chunkId, "bm25"))
        .filter(
          (candidate): candidate is RankedCandidate => candidate !== null
        );
      const vectorCandidates = vectorHits
        .map((hit) => toCandidate(hit.chunkId, "vector"))
        .filter(
          (candidate): candidate is RankedCandidate => candidate !== null
        );
      return { bm25: bm25Candidates, vector: vectorCandidates };
    } catch (error) {
      throw new StoreUnavailableError({
        cause: error,
        message: `retrieval store unavailable: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
  }

  async embeddingReport(): Promise<EmbeddingReport> {
    try {
      await this.assertSchemaReady();
      const { rows } = await this.pool.query<Record<string, unknown>>(
        EMBEDDING_MODEL_COUNT_SQL
      );
      return {
        configuredModel: this.provider.model,
        storedModels: Effect.runSync(parseEmbeddingModelCounts(rows)),
      };
    } catch (error) {
      throw new StoreUnavailableError({
        cause: error,
        message: `retrieval store unavailable: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
  }

  /** Readiness probe; throws (fast) when the database is unreachable or not migrated. */
  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
    await this.assertSchemaReady();
  }
}
