// slop: the sink and the error it fails with are one contract; splitting the
// error into its own file would let callers depend on it without the class
// whose behaviour defines it.
// oxlint-disable max-classes-per-file
/**
 * Postgres pipeline sink: chunk → embed → upsert in one transaction, plus
 * two-clock deletion for tombstones. Embeddings use the same
 * `KNOWLEDGE_EMBEDDING_*` config as retrieval so query and document vectors
 * come from one model.
 */

import { Data, Result, Schema } from "effect";

import { embeddingWorkerConfigFromEnv } from "../../src/embedder.ts";
import type { EmbeddingWorkerConfig } from "../../src/embedder.ts";
import type { GitSourceManifest } from "../../src/git-source.ts";
import { GitSourceManifestSchema } from "../../src/git/sync.ts";
import { processDocumentVersion } from "../../src/ingest.ts";
import type { DocumentIngestOutcome } from "../../src/ingest.ts";
import {
  buildChunkSupersede,
  buildDocumentTombstone,
} from "../../src/schema.ts";
import type { PgPool } from "../../src/shared/pg-transaction.ts";
import { withTransaction } from "../../src/shared/pg-transaction.ts";
import type { GitManifestStore } from "./git-sync.ts";
import type {
  PipelineDocument,
  PipelineSink,
  PipelineSinkOutcome,
} from "./pipeline-worker.ts";

// The ways the sink can refuse data it cannot represent: a manifest row that
// does not match the schema, or a document that is not a document version.
export const KnowledgeSinkErrorKindSchema = Schema.Literals([
  "manifest",
  "document",
]);
export type KnowledgeSinkErrorKind = typeof KnowledgeSinkErrorKindSchema.Type;

export class KnowledgeSinkError extends Data.TaggedError("KnowledgeSinkError")<{
  readonly kind: KnowledgeSinkErrorKind;
  readonly message: string;
}> {}

export const knowledgeSinkError = (
  kind: KnowledgeSinkErrorKind,
  message: string
): KnowledgeSinkError => new KnowledgeSinkError({ kind, message });

export interface PgSinkOptions {
  /** Embedding worker config; defaults to the shared env knobs. */
  config?: EmbeddingWorkerConfig;
  env?: Record<string, string | undefined>;
  /** Structured sink log (identifiers + counts only). */
  log?: (entry: Record<string, string | number | boolean | null>) => void;
}

const PipelineDocumentSchema = Schema.Struct({
  content: Schema.String,
  documentId: Schema.NonEmptyString,
  externalId: Schema.NonEmptyString,
  format: Schema.Literals(["code", "markdown", "text"]),
  namespace: Schema.NonEmptyString,
  source: Schema.NonEmptyString,
  title: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  versionId: Schema.NonEmptyString,
});

const ManifestRowSchema = Schema.Struct({
  commit_sha: Schema.optionalKey(Schema.NullOr(Schema.String)),
  entries: Schema.optionalKey(Schema.Unknown),
});

const decodeManifest = Schema.decodeUnknownResult(GitSourceManifestSchema);
const decodeManifestRow = Schema.decodeUnknownResult(ManifestRowSchema);
const decodeDocument = Schema.decodeUnknownResult(PipelineDocumentSchema);
const decodeDocumentId = Schema.decodeUnknownResult(Schema.NonEmptyString);

const asManifest = (
  row: Record<string, unknown> | undefined,
  sourceKey: string
): GitSourceManifest => {
  if (row === undefined) {
    return { commitSha: null, entries: {}, sourceKey };
  }
  const decodedRow = decodeManifestRow(row);
  if (Result.isFailure(decodedRow)) {
    throw knowledgeSinkError(
      "manifest",
      "knowledge-sink: the manifest row did not decode"
    );
  }
  const decoded = decodeManifest({
    commitSha: decodedRow.success.commit_sha ?? null,
    entries: decodedRow.success.entries ?? {},
    sourceKey,
  });
  if (Result.isFailure(decoded)) {
    throw knowledgeSinkError(
      "manifest",
      "knowledge-sink: manifest entries are not a JSON object"
    );
  }
  return decoded.success;
};

/**
 * Pipeline sink and git manifest store over the service's pg pool. Single
 * statements use the pool; transactions check out their own connection.
 */
export class PgKnowledgeSink implements PipelineSink, GitManifestStore {
  private readonly pool: PgPool;
  private readonly config: EmbeddingWorkerConfig;
  private readonly log: PgSinkOptions["log"];

  constructor(pool: PgPool, options: PgSinkOptions = {}) {
    this.pool = pool;
    this.config =
      options.config ??
      embeddingWorkerConfigFromEnv(options.env ?? process.env);
    this.log = options.log;
  }

  async loadManifest(sourceKey: string): Promise<GitSourceManifest> {
    const { rows } = await this.pool.query(
      "SELECT commit_sha, entries FROM git_source_manifest WHERE source_key = $1",
      [sourceKey]
    );
    return asManifest(rows[0], sourceKey);
  }

  async saveManifest(manifest: GitSourceManifest): Promise<void> {
    const decoded = decodeManifest(manifest);
    if (Result.isFailure(decoded)) {
      throw knowledgeSinkError(
        "manifest",
        "knowledge-sink: the manifest to save did not decode"
      );
    }
    const { commitSha, entries, sourceKey } = decoded.success;
    await this.pool.query(
      `INSERT INTO git_source_manifest (source_key, commit_sha, entries)
VALUES ($1, $2, $3::jsonb)
ON CONFLICT (source_key) DO UPDATE SET
  commit_sha = EXCLUDED.commit_sha,
  entries = EXCLUDED.entries,
  updated_at = now()`,
      [sourceKey, commitSha, JSON.stringify(entries)]
    );
  }

  async processDocumentVersion(
    doc: PipelineDocument
  ): Promise<PipelineSinkOutcome> {
    const decoded = decodeDocument(doc);
    if (Result.isFailure(decoded)) {
      throw knowledgeSinkError(
        "document",
        `knowledge-sink: document ${JSON.stringify(doc.documentId)} did not decode`
      );
    }
    const version = decoded.success;
    const outcome: DocumentIngestOutcome = await processDocumentVersion(
      this.pool,
      {
        content: version.content,
        documentId: version.documentId,
        externalId: version.externalId,
        format: version.format,
        namespace: version.namespace,
        source: version.source,
        title: version.title,
        url: version.url,
        versionId: version.versionId,
      },
      {
        config: this.config,
        ...(this.log === undefined ? {} : { log: this.log }),
      }
    );
    return {
      chunks: outcome.totalChunks,
      status: outcome.status,
    };
  }

  async tombstoneDocument(documentId: string): Promise<void> {
    const decoded = decodeDocumentId(documentId);
    if (Result.isFailure(decoded)) {
      throw knowledgeSinkError(
        "document",
        "knowledge-sink: tombstone document id must be a non-empty string"
      );
    }
    await withTransaction(this.pool, async (client) => {
      const tombstone = buildDocumentTombstone(decoded.success);
      await client.query(tombstone.text, tombstone.params);
      const supersede = buildChunkSupersede(decoded.success);
      await client.query(supersede.text, supersede.params);
    });
  }
}
