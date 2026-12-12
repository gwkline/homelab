import { Effect, Schema } from "effect";

import type { SchemaQuery } from "../schema/queries.ts";
import { ingestError } from "./errors.ts";
import type { IngestError } from "./errors.ts";
import {
  ChunkUpsertRowSchema,
  DocumentCurrentVersionInputSchema,
  DocumentVersionIdInputSchema,
  SupersedeChunksInputSchema,
} from "./schema.ts";

const decodeInput = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  input: unknown,
  label: string
): Effect.Effect<S["Type"], IngestError> =>
  Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError((issue) =>
      ingestError("statement", `ingest: invalid ${label}: ${issue.message}`)
    )
  );

const toPgvectorLiteral = (embedding: readonly number[]): string =>
  `[${embedding.map(String).join(",")}]`;

/**
 * Unchanged text reactivates its existing row instead of duplicating it. A
 * failed re-embed keeps the previous embedding pair (COALESCE), and
 * `chunk_id` is never updated so citations stay stable across re-chunking.
 */
export const buildChunkUpsertQuery = (
  input: unknown
): Effect.Effect<SchemaQuery, IngestError> =>
  Effect.gen(function* build() {
    const row = yield* decodeInput(ChunkUpsertRowSchema, input, "chunk upsert");
    return {
      params: [
        row.chunkId,
        row.documentId,
        row.versionId,
        row.namespace,
        row.idx,
        row.text,
        row.contentHash,
        JSON.stringify(row.anchors),
        row.embedding === null ? null : toPgvectorLiteral(row.embedding),
        row.embeddingModel,
        row.chunkerVersion,
      ],
      text: `INSERT INTO chunks
  (chunk_id, document_id, version_id, namespace, idx, text, content_hash, anchors, embedding, embedding_model, chunker_version)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::vector, $10, $11)
ON CONFLICT (document_id, content_hash) DO UPDATE SET
  version_id = EXCLUDED.version_id,
  namespace = EXCLUDED.namespace,
  idx = EXCLUDED.idx,
  text = EXCLUDED.text,
  anchors = EXCLUDED.anchors,
  chunker_version = EXCLUDED.chunker_version,
  embedding = COALESCE(EXCLUDED.embedding, chunks.embedding),
  embedding_model = COALESCE(EXCLUDED.embedding_model, chunks.embedding_model),
  valid_from = now(),
  valid_to = NULL`,
    };
  });

/**
 * Supersedes live chunks whose content hash is absent from the new version.
 * Keying on content hash stays correct when the chunker re-ids chunks.
 */
export const buildSupersedeChunksQuery = (
  input: unknown
): Effect.Effect<SchemaQuery, IngestError> =>
  Effect.gen(function* build() {
    const { documentId, keepContentHashes } = yield* decodeInput(
      SupersedeChunksInputSchema,
      input,
      "chunk supersede"
    );
    return {
      params: [documentId, keepContentHashes],
      text: `UPDATE chunks
SET valid_to = now()
WHERE document_id = $1
  AND valid_to IS NULL
  AND NOT (content_hash = ANY($2))`,
    };
  });

/** Used when the version-bump upsert returns nothing because content is unchanged. */
export const buildDocumentCurrentVersionQuery = (
  input: unknown
): Effect.Effect<SchemaQuery, IngestError> =>
  Effect.gen(function* build() {
    const { externalId, namespace, source } = yield* decodeInput(
      DocumentCurrentVersionInputSchema,
      input,
      "document current version"
    );
    return {
      params: [namespace, source, externalId],
      text: `SELECT id, version FROM document
WHERE namespace = $1 AND source = $2 AND external_id = $3`,
    };
  });

/** History is append-only, so on conflict the chunks cite the existing row. */
export const buildDocumentVersionIdQuery = (
  input: unknown
): Effect.Effect<SchemaQuery, IngestError> =>
  Effect.gen(function* build() {
    const { documentId, version } = yield* decodeInput(
      DocumentVersionIdInputSchema,
      input,
      "document version id"
    );
    return {
      params: [documentId, version],
      text: `SELECT id FROM document_version
WHERE document_id = $1 AND version = $2`,
    };
  });
