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
 * GitHub citations identify their repository; other sources use `document.id`.
 * `provenance.ingestionEventId` and `version.commit` come from the cited
 * `document_version`. Tags are not stored.
 */

import { Effect, Schema } from "effect";

import { firstMarkdownHeading } from "../../src/chunk/layout.ts";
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
import { VECTOR_SIMILARITY_FLOOR } from "../../src/search/diversify.ts";
import {
  EMBEDDING_MODEL_COUNT_SQL,
  buildPgvectorSearchQuery,
  parseAnchors,
  parseEmbeddingModelCounts,
  parsePgvectorRows,
} from "../../src/search/pgvector.ts";
import type { CitationAnchor, PgvectorHit } from "../../src/search/pgvector.ts";
import { sourceIsStale } from "../ingest/staleness.ts";
import type { SqlQuery } from "../postgres.ts";
import type {
  ChannelResults,
  ChunkRecord,
  DocumentVersion,
  EmbeddingReport,
  RankedCandidate,
  RetrievalStore,
  SearchOptions,
  SourceKind,
  SourceRef,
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
  commit_sha: Schema.NullOr(Schema.String),
  created_at: TimestampSchema,
  document_id: Schema.NonEmptyString,
  external_id: Schema.NonEmptyString,
  namespace: Schema.String,
  registered_source_id: Schema.NullOr(Schema.String),
  source: Schema.String,
  text: Schema.NonEmptyString,
  title: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  valid_to: Schema.NullOr(TimestampSchema),
  version_row_id: Schema.NonEmptyString,
});

const githubBlobPattern =
  /^https:\/\/github\.com\/(?<sourceId>[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/blob\/(?<urlCommit>[a-fA-F0-9]{7,64})\/(?<urlPath>.+)$/u;

const citationCommit = (
  row: typeof MetadataRowSchema.Type,
  urlCommit: string | undefined
): string | null => {
  if (row.commit_sha !== null && /^[a-f0-9]{7,64}$/iu.test(row.commit_sha)) {
    return row.commit_sha;
  }
  if (urlCommit !== undefined && /^[a-f0-9]{7,64}$/iu.test(urlCommit)) {
    return urlCommit;
  }
  return null;
};

const citationTitle = (row: typeof MetadataRowSchema.Type): string => {
  const basename = row.external_id.split("/").at(-1) ?? row.external_id;
  if (
    row.title !== null &&
    row.title.length > 0 &&
    row.title !== basename &&
    row.title !== row.external_id
  ) {
    return row.title;
  }
  return firstMarkdownHeading(row.text) ?? row.external_id;
};

const citationMatchesSourceFilter = (
  row: typeof MetadataRowSchema.Type,
  source: SourceRef,
  sourceIds: readonly string[]
): boolean => {
  if (sourceIds.length === 0) {
    return true;
  }
  return (
    sourceIds.includes(source.sourceId) ||
    sourceIds.includes(row.document_id) ||
    (row.registered_source_id !== null &&
      sourceIds.includes(row.registered_source_id))
  );
};

const citationSource = (row: typeof MetadataRowSchema.Type): SourceRef => {
  const encodedPath = row.external_id
    .split("/")
    .map(encodeURIComponent)
    .join("/");
  const github =
    row.url === null ? undefined : githubBlobPattern.exec(row.url)?.groups;
  const commit = citationCommit(row, github?.urlCommit);
  if (
    row.source === "git" &&
    github?.sourceId !== undefined &&
    commit !== null &&
    (github.urlPath === encodedPath || github.urlPath === row.external_id)
  ) {
    return {
      kind: "github",
      path: row.external_id,
      sourceId: github.sourceId,
      url: `https://github.com/${github.sourceId}/blob/${commit}/${encodedPath}`,
    };
  }
  return {
    kind: contractSourceKind(row.source),
    path: row.external_id,
    sourceId: row.registered_source_id ?? github?.sourceId ?? row.document_id,
    url: row.url,
  };
};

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
       v.id AS version_row_id, v.created_at, v.commit_sha,
       latest.source_id AS registered_source_id
FROM chunks c
JOIN document d ON d.id = c.document_id
JOIN document_version v ON v.id = c.version_id
LEFT JOIN LATERAL (
  SELECT idoc.source_id
  FROM ingest_document idoc
  WHERE idoc.namespace = d.namespace AND idoc.external_id = d.external_id
  ORDER BY idoc.published_at DESC, idoc.document_id DESC
  LIMIT 1
) latest ON true
WHERE c.chunk_id = ANY($1::text[])
  AND d.deleted_at IS NULL
  AND (cardinality($2::text[]) = 0 OR d.id = ANY($2)
       OR latest.source_id = ANY($2)
       OR (d.source = 'git' AND d.url LIKE 'https://github.com/%'
           AND (split_part(d.url, '/', 4) || '/' || split_part(d.url, '/', 5)) = ANY($2)))`,
});

export class PgRetrievalStore implements RetrievalStore {
  private readonly query: SqlQuery;
  private readonly provider: EmbeddingProvider;
  private schemaReady = false;
  readonly vectorSearch: boolean;

  constructor(query: SqlQuery, options: PgStoreOptions) {
    this.query = query;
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
    const version = await Effect.runPromise(readSchemaVersionWith(this.query));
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
          namespaces: options.namespaces ?? [options.namespace],
          pathPrefixes: options.filters.pathPrefixes ?? [],
        })
      );
      const bm25Rows = await Effect.runPromise(
        this.query(bm25.text, bm25.params)
      );
      const bm25Hits = Effect.runSync(parseBm25Rows(bm25Rows));

      let vectorHits: readonly PgvectorHit[] = [];
      if (options.queryEmbedding !== null) {
        const vector = Effect.runSync(
          buildPgvectorSearchQuery(options.queryEmbedding, {
            embeddingModel: this.provider.model,
            includeSuperseded,
            limit: options.limitPerChannel,
            namespace: options.namespace,
            namespaces: options.namespaces ?? [options.namespace],
            pathPrefixes: options.filters.pathPrefixes ?? [],
          })
        );
        const vectorRows = await Effect.runPromise(
          this.query(vector.text, vector.params)
        );
        vectorHits = Effect.runSync(parsePgvectorRows(vectorRows));
      }

      const candidates = new Map<string, { bm25?: number; vector?: number }>();
      for (const hit of bm25Hits) {
        // `<@>` returns the NEGative BM25 score; the contract reports BM25.
        candidates.set(hit.chunkId, { bm25: -hit.score });
      }
      for (const hit of vectorHits) {
        const similarity = 1 - hit.distance;
        if (similarity < VECTOR_SIMILARITY_FLOOR) {
          continue;
        }
        const existing = candidates.get(hit.chunkId) ?? {};
        // Cosine similarity: 1 - cosine distance.
        candidates.set(hit.chunkId, { ...existing, vector: similarity });
      }

      const ids = [...candidates.keys()];
      const metadataQuery = buildMetadataQuery(ids, options.filters.sourceIds);
      const metadata = await Effect.runPromise(
        this.query(metadataQuery.text, metadataQuery.params)
      );
      const rows = decodeMetadata(metadata);
      const { sourceIds } = options.filters;
      const byChunkId = new Map<string, ChunkRecord>();
      for (const [index, row] of rows.entries()) {
        const source = citationSource(row);
        if (!citationMatchesSourceFilter(row, source, sourceIds)) {
          continue;
        }
        const context = `pg-store: citation row ${index}`;
        const anchors = Effect.runSync(
          parseAnchors(row.anchors, `${context} (${row.chunk_id})`)
        );
        const createdAt = iso(row.created_at);
        const version: DocumentVersion = {
          commit: citationCommit(
            row,
            row.url === null
              ? undefined
              : githubBlobPattern.exec(row.url)?.groups?.urlCommit
          ),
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
          source,
          tags: [],
          text: row.text,
          title: citationTitle(row),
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

  async sourceStalenessReport(): Promise<{
    readonly sources: number;
    readonly stale: number;
  }> {
    try {
      await this.assertSchemaReady();
      const rows = await Effect.runPromise(
        this.query(
          `SELECT s.kind,
  (
    SELECT MAX(j.finished_at) FROM ingest_job j
    WHERE j.source_id = s.source_id AND j.namespace = s.namespace AND j.status = 'succeeded'
  ) AS last_sync_at
FROM ingest_source s`,
          []
        )
      );
      let stale = 0;
      for (const row of rows) {
        const kind = typeof row["kind"] === "string" ? row["kind"] : "";
        const last = row["last_sync_at"];
        let lastSyncAt: string | null = null;
        if (last instanceof Date) {
          lastSyncAt = last.toISOString();
        } else if (typeof last === "string") {
          lastSyncAt = last;
        }
        if (sourceIsStale({ kind, lastSyncAt })) {
          stale += 1;
        }
      }
      return { sources: rows.length, stale };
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
      const rows = await Effect.runPromise(
        this.query(EMBEDDING_MODEL_COUNT_SQL)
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
    await Effect.runPromise(this.query("SELECT 1"));
    await this.assertSchemaReady();
  }
}
