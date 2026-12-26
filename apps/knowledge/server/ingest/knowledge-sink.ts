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

import { Data, Effect, Result, Schema } from "effect";
import type { ManagedRuntime } from "effect";
import { FetchHttpClient } from "effect/http";
import { SqlClient } from "effect/sql";
import { isSqlError } from "effect/sql/SqlError";

import { embeddingWorkerConfigFromEnv } from "../../src/embed/engine.ts";
import type { EmbeddingWorkerConfig } from "../../src/embed/engine.ts";
import { embeddingProviderFromEnv } from "../../src/embed/providers.ts";
import type { EmbeddingEnv } from "../../src/embed/providers.ts";
import {
  GIT_SOURCE_KIND,
  GitSourceManifestSchema,
} from "../../src/git/sync.ts";
import type { GitLiveDocument, GitSourceManifest } from "../../src/git/sync.ts";
import { processDocumentVersion } from "../../src/ingest/index.ts";
import {
  buildChunkSupersede,
  buildDocumentTombstone,
} from "../../src/schema/index.ts";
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
  readonly config: EmbeddingWorkerConfig;
  /** Structured sink log (identifiers + counts only). */
  readonly log?: (
    entry: Record<string, string | number | boolean | null>
  ) => void;
}

/** The embedding worker config from the knobs retrieval reads too. */
export const sinkEmbeddingConfigFromEnv = (env: EmbeddingEnv) =>
  embeddingProviderFromEnv(env).pipe(
    Effect.flatMap((provider) => embeddingWorkerConfigFromEnv(env, provider)),
    Effect.provide(FetchHttpClient.layer)
  );

// The driver's `SqlError` message is generic, and a job's recorded failure has
// to carry the server's reason.
const withServerReason = <E>(error: E): E | Error =>
  isSqlError(error) && error.reason.cause instanceof Error
    ? new Error(error.reason.cause.message, { cause: error })
    : error;

const PipelineDocumentSchema = Schema.Struct({
  commit: Schema.optionalKey(Schema.NullOr(Schema.String)),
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

const LiveDocumentRowSchema = Schema.Struct({
  external_id: Schema.NonEmptyString,
  id: Schema.NonEmptyString,
});

const decodeManifest = Schema.decodeUnknownResult(GitSourceManifestSchema);
const decodeManifestRow = Schema.decodeUnknownResult(ManifestRowSchema);
const decodeLiveDocumentRow = Schema.decodeUnknownResult(LiveDocumentRowSchema);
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
 * Pipeline sink and git manifest store over the service's SQL client. A
 * transaction reserves its own connection; single statements use the pool.
 */
export class PgKnowledgeSink implements PipelineSink, GitManifestStore {
  private readonly runtime: ManagedRuntime.ManagedRuntime<
    SqlClient.SqlClient,
    unknown
  >;
  private readonly config: EmbeddingWorkerConfig;
  private readonly log: PgSinkOptions["log"];

  constructor(
    runtime: ManagedRuntime.ManagedRuntime<SqlClient.SqlClient, unknown>,
    options: PgSinkOptions
  ) {
    this.runtime = runtime;
    this.config = options.config;
    this.log = options.log;
  }

  private run<A, E>(
    effect: Effect.Effect<A, E, SqlClient.SqlClient>
  ): Promise<A> {
    return this.runtime.runPromise(Effect.mapError(effect, withServerReason));
  }

  private query(
    text: string,
    params: readonly unknown[]
  ): Promise<readonly Record<string, unknown>[]> {
    return this.run(
      SqlClient.SqlClient.pipe(
        Effect.flatMap((sql) =>
          sql.unsafe<Record<string, unknown>>(text, params)
        )
      )
    );
  }

  async loadManifest(sourceKey: string): Promise<GitSourceManifest> {
    const rows = await this.query(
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
    await this.query(
      `INSERT INTO git_source_manifest (source_key, commit_sha, entries)
VALUES ($1, $2, $3::jsonb)
ON CONFLICT (source_key) DO UPDATE SET
  commit_sha = EXCLUDED.commit_sha,
  entries = EXCLUDED.entries,
  updated_at = now()`,
      [sourceKey, commitSha, JSON.stringify(entries)]
    );
  }

  async listLiveDocuments(
    namespace: string,
    sourceId: string
  ): Promise<readonly GitLiveDocument[]> {
    const decodedNamespace = decodeDocumentId(namespace);
    if (Result.isFailure(decodedNamespace)) {
      throw knowledgeSinkError(
        "document",
        "knowledge-sink: live document namespace must be a non-empty string"
      );
    }
    const decodedSourceId = decodeDocumentId(sourceId);
    if (Result.isFailure(decodedSourceId)) {
      throw knowledgeSinkError(
        "document",
        "knowledge-sink: live document source id must be a non-empty string"
      );
    }
    const rows = await this.query(
      `SELECT d.id, d.external_id
FROM document d
LEFT JOIN LATERAL (
  SELECT idoc.source_id, idoc.commit_ref
  FROM ingest_document idoc
  WHERE idoc.namespace = d.namespace
    AND idoc.external_id = d.external_id
  ORDER BY idoc.published_at DESC, idoc.document_id DESC
  LIMIT 1
) latest ON true
WHERE d.namespace = $1
  AND d.source = $2
  AND d.deleted_at IS NULL
  AND COALESCE(latest.source_id, $3) = $3
  AND (d.url IS NOT NULL OR latest.commit_ref IS NOT NULL)
ORDER BY d.external_id ASC, d.id ASC`,
      [decodedNamespace.success, GIT_SOURCE_KIND, decodedSourceId.success]
    );
    const liveDocuments: GitLiveDocument[] = [];
    for (const row of rows) {
      const decoded = decodeLiveDocumentRow(row);
      if (Result.isFailure(decoded)) {
        throw knowledgeSinkError(
          "document",
          "knowledge-sink: live document row did not decode"
        );
      }
      liveDocuments.push({
        documentId: decoded.success.id,
        externalId: decoded.success.external_id,
      });
    }
    return liveDocuments;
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
    const outcome = await this.runtime.runPromise(
      processDocumentVersion(decoded.success, {
        config: this.config,
        ...(this.log === undefined ? {} : { log: this.log }),
      })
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
    await this.run(
      SqlClient.SqlClient.pipe(
        Effect.flatMap((sql) =>
          sql.withTransaction(
            Effect.gen(function* tombstone() {
              yield* yield* buildDocumentTombstone(decoded.success);
              yield* yield* buildChunkSupersede(decoded.success);
            })
          )
        )
      )
    );
  }
}
