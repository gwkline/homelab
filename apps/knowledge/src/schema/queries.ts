import type {
  ChunkUpsertInput,
  DocumentUpsertInput,
  DocumentVersionGeneratedInput,
  DocumentVersionInput,
  NamespaceRegistrationInput,
} from "./schema.ts";

/** A parameterized statement before it reaches a driver. */
export interface SchemaQuery {
  readonly text: string;
  readonly params: readonly unknown[];
}

/**
 * `document` and `chunks` reference the registry, so ingest registers the
 * namespace first and this insert is idempotent for a repeat.
 */
export const namespaceRegistrationQuery = (
  input: NamespaceRegistrationInput
): SchemaQuery => ({
  params: [input.namespace, input.description ?? null],
  text: `INSERT INTO knowledge_namespace (name, description)
VALUES ($1, $2)
ON CONFLICT (name) DO NOTHING`,
});

/**
 * Identity is `(namespace, source, external_id)`, so a changed hash bumps the
 * version and clears a tombstone while an unchanged hash filters the update
 * out entirely.
 */
export const documentUpsertQuery = (
  input: DocumentUpsertInput
): SchemaQuery => ({
  params: [
    input.id,
    input.namespace,
    input.source,
    input.externalId,
    input.title ?? null,
    input.url ?? null,
    input.contentHash,
  ],
  text: `INSERT INTO document
  (id, namespace, source, external_id, title, url, version, content_hash)
VALUES ($1, $2, $3, $4, $5, $6, 1, $7)
ON CONFLICT (namespace, source, external_id) DO UPDATE SET
  version = document.version + 1,
  content_hash = EXCLUDED.content_hash,
  title = EXCLUDED.title,
  url = EXCLUDED.url,
  deleted_at = NULL,
  updated_at = now()
WHERE document.content_hash IS DISTINCT FROM EXCLUDED.content_hash OR document.deleted_at IS NOT NULL
RETURNING id, version`,
});

/** History is append-only; the unique pair makes a replayed insert a no-op. */
export const documentVersionInsertQuery = (
  input: DocumentVersionInput
): SchemaQuery => ({
  params: [
    input.id,
    input.documentId,
    input.version,
    input.contentHash,
    input.commit ?? null,
  ],
  text: `INSERT INTO document_version (id, document_id, version, content_hash, commit_sha)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (document_id, version) DO NOTHING
RETURNING id`,
});

/**
 * The deterministic id is claimed by another version of the same document, so
 * the new version row is recorded under a generated id.
 */
export const documentVersionInsertGeneratedQuery = (
  input: DocumentVersionGeneratedInput
): SchemaQuery => ({
  params: [
    input.documentId,
    input.version,
    input.contentHash,
    input.commit ?? null,
  ],
  text: `INSERT INTO document_version (document_id, version, content_hash, commit_sha)
VALUES ($1, $2, $3, $4)
ON CONFLICT (document_id, version) DO NOTHING
RETURNING id`,
});

/**
 * Resolves a deterministic version id before inserting it: a replay can
 * recompute an id another version already claimed, and a primary-key error
 * would abort the whole transaction.
 */
export const documentVersionIdLookupQuery = (
  versionId: string
): SchemaQuery => ({
  params: [versionId],
  text: `SELECT id, document_id, version FROM document_version WHERE id = $1`,
});

/** Superseded chunks leave the channels' partial indexes, and BM25 stats, at once. */
export const chunkSupersedeQuery = (documentId: string): SchemaQuery => ({
  params: [documentId],
  text: `UPDATE chunks
SET valid_to = now()
WHERE document_id = $1 AND valid_to IS NULL
RETURNING chunk_id`,
});

/**
 * Chunk identity is content-addressed, and the SET list omits `embedding`, so
 * unchanged text never re-embeds.
 */
export const chunkUpsertQuery = (input: ChunkUpsertInput): SchemaQuery => ({
  params: [
    input.chunkId,
    input.documentId,
    input.versionId,
    input.namespace,
    input.idx,
    input.text,
    input.contentHash,
    JSON.stringify(input.anchors),
    input.chunkerVersion,
  ],
  text: `INSERT INTO chunks
  (chunk_id, document_id, version_id, namespace, idx, text, content_hash, anchors, chunker_version)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
ON CONFLICT (document_id, content_hash) DO UPDATE SET
  version_id = EXCLUDED.version_id,
  namespace = EXCLUDED.namespace,
  idx = EXCLUDED.idx,
  text = EXCLUDED.text,
  anchors = EXCLUDED.anchors,
  chunker_version = EXCLUDED.chunker_version,
  valid_from = now(),
  valid_to = NULL
RETURNING chunk_id`,
});

/** Pair with `chunkSupersedeQuery`: the channels filter on `valid_to` only. */
export const documentTombstoneQuery = (documentId: string): SchemaQuery => ({
  params: [documentId],
  text: `UPDATE document
SET deleted_at = COALESCE(deleted_at, now()), updated_at = now()
WHERE id = $1
RETURNING id, deleted_at`,
});

/** Clearing a tombstone makes the document visible again once its chunks are live. */
export const documentRestoreQuery = (documentId: string): SchemaQuery => ({
  params: [documentId],
  text: `UPDATE document
SET deleted_at = NULL, updated_at = now()
WHERE id = $1
RETURNING id`,
});

/** Reactivates the current version's chunks after a restore, and no other version's. */
export const chunkReactivateCurrentQuery = (
  documentId: string
): SchemaQuery => ({
  params: [documentId],
  text: `UPDATE chunks c
SET valid_to = NULL, valid_from = now()
FROM document d, document_version v
WHERE d.id = $1
  AND v.document_id = d.id
  AND v.version = d.version
  AND c.document_id = d.id
  AND c.version_id = v.id
  AND c.valid_to IS NOT NULL
RETURNING c.chunk_id`,
});
