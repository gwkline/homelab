/**
 * The ingest pipeline: one fetched document version is chunked, embedded, and
 * persisted in one transaction (ADR-002 D5). Reprocessing is idempotent
 * because chunks are content-addressed on `(document_id, content_hash)`.
 *
 * A chunk whose embedding failed is still persisted with a NULL embedding so
 * BM25 keeps serving it and the re-embed backfill can report it. Logs carry
 * only identifiers and counts, never document or chunk text.
 */

import { isPostgresError } from "@homelab/pg/errors";
import type { PostgresError } from "@homelab/pg/errors";
import { withTransaction } from "@homelab/pg/transaction";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { isSqlError } from "effect/sql/SqlError";
import type { SqlError } from "effect/sql/SqlError";

import {
  CHUNKER_VERSION,
  chunkDocumentVersion,
  sha256Hex,
} from "../chunk/index.ts";
import type { ChunkError, PreparedChunk } from "../chunk/index.ts";
import { embedChunkTexts } from "../embed/engine.ts";
import type { EmbeddingWorkerConfig } from "../embed/engine.ts";
import {
  buildDocumentUpsert,
  buildDocumentVersionIdLookup,
  buildDocumentVersionInsert,
  buildDocumentVersionInsertGenerated,
  buildNamespaceRegistration,
} from "../schema/index.ts";
import type { KnowledgeSchemaError } from "../schema/index.ts";
import type { KnowledgeStatement } from "../schema/statements.ts";
import { ingestError } from "./errors.ts";
import type { IngestError } from "./errors.ts";
import {
  buildChunkUpsertQuery,
  buildDocumentCurrentVersionQuery,
  buildDocumentVersionIdQuery,
  buildSupersedeChunksQuery,
} from "./queries.ts";
import {
  ClaimedVersionRowSchema,
  DocumentIdRowSchema,
  DocumentRowSchema,
  IngestDocumentVersionSchema,
} from "./schema.ts";
import type {
  DocumentIngestOutcome,
  FailedChunk,
  IngestDocumentVersion,
  IngestLogEntry,
} from "./schema.ts";

export interface IngestRunOptions {
  readonly config: EmbeddingWorkerConfig;
  readonly jobId?: string;
  readonly log?: (entry: IngestLogEntry) => void;
}

const noopLog = (_entry: IngestLogEntry): undefined => undefined;

const decodeDocument = Schema.decodeUnknownEffect(IngestDocumentVersionSchema);

const fromChunkError = (error: ChunkError): IngestError =>
  ingestError("chunk", error.message);

const fromSchemaError = (error: KnowledgeSchemaError): IngestError =>
  ingestError("statement", error.message);

const fromPostgresError = (error: PostgresError): IngestError =>
  ingestError("database", error.message, error.retryable);

const emit = (
  log: (entry: IngestLogEntry) => void,
  entry: IngestLogEntry
): Effect.Effect<void> => Effect.sync(() => log(entry));

const runSchemaStatement = (
  built: Effect.Effect<
    KnowledgeStatement,
    KnowledgeSchemaError,
    SqlClient.SqlClient
  >
): Effect.Effect<
  readonly Record<string, unknown>[],
  IngestError | SqlError,
  SqlClient.SqlClient
> =>
  Effect.gen(function* run() {
    const statement = yield* built.pipe(Effect.mapError(fromSchemaError));
    return yield* statement;
  });

const readFirstRow = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  rows: readonly Record<string, unknown>[],
  label: string
): Effect.Effect<S["Type"], IngestError> =>
  Effect.gen(function* read() {
    const [row] = rows;
    if (row === undefined) {
      return yield* Effect.fail(
        ingestError("invariant", `ingest: ${label} returned no rows`)
      );
    }
    return yield* Schema.decodeUnknownEffect(schema)(row).pipe(
      Effect.mapError((issue) =>
        ingestError("row", `ingest: ${label} is unreadable: ${issue.message}`)
      )
    );
  });

interface PersistInput {
  readonly chunks: readonly PreparedChunk[];
  readonly contentHash: string;
  readonly document: IngestDocumentVersion;
  readonly embeddings: ReadonlyMap<number, readonly number[]>;
  readonly model: string;
}

interface PersistedVersion {
  readonly documentId: string;
  readonly versionId: string;
}

/**
 * Any database failure rolls back the whole version swap; embedding failures
 * do not, and are reported per chunk as `status: "partial"`.
 */
const persistVersion = (
  input: PersistInput
): Effect.Effect<PersistedVersion, IngestError, SqlClient.SqlClient> =>
  Effect.gen(function* persist() {
    const { chunks, contentHash, document, embeddings, model } = input;
    const sql = yield* SqlClient.SqlClient;

    return yield* withTransaction(
      Effect.gen(function* transaction() {
        yield* runSchemaStatement(
          buildNamespaceRegistration({ namespace: document.namespace })
        );

        const upserted = yield* runSchemaStatement(
          buildDocumentUpsert({
            contentHash,
            externalId: document.externalId,
            id: document.documentId,
            namespace: document.namespace,
            source: document.source,
            ...(document.title === undefined ? {} : { title: document.title }),
            ...(document.url === undefined ? {} : { url: document.url }),
          })
        );

        const [upsertRow] = upserted;
        let documentRows: readonly Record<string, unknown>[];
        if (upsertRow === undefined) {
          // Unchanged content: the DO UPDATE guard filtered the upsert.
          const current = yield* buildDocumentCurrentVersionQuery({
            externalId: document.externalId,
            namespace: document.namespace,
            source: document.source,
          });
          documentRows = yield* sql.unsafe<Record<string, unknown>>(
            current.text,
            current.params
          );
        } else {
          documentRows = [upsertRow];
        }
        const documentRow = yield* readFirstRow(
          DocumentRowSchema,
          documentRows,
          `document ${document.namespace}/${document.source}/${document.externalId}`
        );
        const storedDocumentId = documentRow.id;
        const documentVersion = documentRow.version;

        // A replay from a deleted git_source_manifest restarts per-file
        // version numbering, so a re-sync can recompute a version id that an
        // earlier epoch already recorded for another version of this
        // document. PostgreSQL aborts the whole transaction when an insert
        // errors, so resolve the id up front instead of catching: an id
        // claimed by another version row goes straight to the generated-id
        // insert, and this exact row is cited as-is.
        const claimedRows = yield* runSchemaStatement(
          buildDocumentVersionIdLookup(document.versionId)
        );
        const [claimedRow] = claimedRows;
        let inserted: readonly Record<string, unknown>[];
        if (claimedRow === undefined) {
          inserted = yield* runSchemaStatement(
            buildDocumentVersionInsert({
              commit: document.commit ?? null,
              contentHash,
              documentId: storedDocumentId,
              id: document.versionId,
              version: documentVersion,
            })
          );
        } else {
          const claimed = yield* readFirstRow(
            ClaimedVersionRowSchema,
            [claimedRow],
            "claimed version id"
          );
          // The id belongs to another version row: record this one under a
          // generated id. This exact row, already recorded, is cited as-is.
          const claimedByAnotherVersion =
            claimed.document_id !== storedDocumentId ||
            claimed.version !== documentVersion;
          inserted = claimedByAnotherVersion
            ? yield* runSchemaStatement(
                buildDocumentVersionInsertGenerated({
                  commit: document.commit ?? null,
                  contentHash,
                  documentId: storedDocumentId,
                  version: documentVersion,
                })
              )
            : [claimedRow];
        }

        const [versionRow] = inserted;
        let versionRows: readonly Record<string, unknown>[];
        if (versionRow === undefined) {
          const existing = yield* buildDocumentVersionIdQuery({
            documentId: storedDocumentId,
            version: documentVersion,
          });
          versionRows = yield* sql.unsafe<Record<string, unknown>>(
            existing.text,
            existing.params
          );
        } else {
          versionRows = [versionRow];
        }
        const storedVersionRow = yield* readFirstRow(
          DocumentIdRowSchema,
          versionRows,
          `document ${storedDocumentId} version ${documentVersion}`
        );
        const storedVersionId = storedVersionRow.id;

        for (const [index, chunk] of chunks.entries()) {
          const embedding = embeddings.get(index) ?? null;
          const built = yield* buildChunkUpsertQuery({
            anchors: chunk.anchors,
            chunkId: chunk.chunkId,
            chunkerVersion: chunk.chunkerVersion,
            contentHash: chunk.contentHash,
            documentId: storedDocumentId,
            embedding,
            embeddingModel: embedding === null ? null : model,
            idx: chunk.idx,
            namespace: chunk.namespace,
            text: chunk.text,
            versionId: storedVersionId,
          });
          yield* sql.unsafe(built.text, built.params);
        }

        const supersede = yield* buildSupersedeChunksQuery({
          documentId: storedDocumentId,
          keepContentHashes: chunks.map((chunk) => chunk.contentHash),
        });
        yield* sql.unsafe(supersede.text, supersede.params);

        return { documentId: storedDocumentId, versionId: storedVersionId };
      })
    ).pipe(
      Effect.mapError((error) => {
        if (isPostgresError(error)) {
          return fromPostgresError(error);
        }
        if (isSqlError(error)) {
          return ingestError("database", error.message, error.isRetryable);
        }
        return error;
      })
    );
  });

export const processDocumentVersion = (
  input: unknown,
  options: IngestRunOptions
): Effect.Effect<DocumentIngestOutcome, IngestError, SqlClient.SqlClient> =>
  Effect.gen(function* run() {
    const document = yield* decodeDocument(input).pipe(
      Effect.mapError((issue) =>
        ingestError("document", `ingest: document is invalid: ${issue.message}`)
      )
    );
    const { config, jobId = null } = options;
    const log = options.log ?? noopLog;
    const contentHash = sha256Hex(document.content);
    const chunks = yield* chunkDocumentVersion(document, {
      maxChars: config.maxChars,
    }).pipe(Effect.mapError(fromChunkError));

    yield* emit(log, {
      bytes: document.content.length,
      chunkerVersion: CHUNKER_VERSION,
      chunks: chunks.length,
      documentId: document.documentId,
      event: "chunked",
      jobId,
      namespace: document.namespace,
      versionId: document.versionId,
    });

    const { embeddings, failures } = yield* embedChunkTexts(
      chunks.map((chunk) => chunk.text),
      config
    );

    yield* emit(log, {
      documentId: document.documentId,
      embedded: embeddings.size,
      event: "embedded",
      failed: failures.size,
      jobId,
      model: config.provider.model,
      provider: config.provider.name,
      versionId: document.versionId,
    });

    const stored = yield* persistVersion({
      chunks,
      contentHash,
      document,
      embeddings,
      model: config.provider.model,
    });

    const failedChunks: FailedChunk[] = [...failures.entries()]
      .toSorted(([a], [b]) => a - b)
      .map(([index, reason]) => {
        const chunk = chunks[index];
        return {
          chunkId: chunk === undefined ? "unknown" : chunk.chunkId,
          reason,
        };
      });
    const status = failedChunks.length === 0 ? "ok" : "partial";

    yield* emit(log, {
      documentId: document.documentId,
      embedded: embeddings.size,
      event: "persisted",
      failed: failedChunks.length,
      jobId,
      namespace: document.namespace,
      status,
      versionId: stored.versionId,
    });

    return {
      chunkerVersion: CHUNKER_VERSION,
      documentId: stored.documentId,
      embeddedCount: embeddings.size,
      failedChunks,
      jobId,
      model: config.provider.model,
      namespace: document.namespace,
      status,
      totalChunks: chunks.length,
      versionId: stored.versionId,
    };
  });
