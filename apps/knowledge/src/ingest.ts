/**
 * Ingest worker: a normalized document version is chunked, embedded, and
 * persisted in one transaction (ADR-002 D5). Reprocessing is idempotent
 * because chunks are content-addressed on `(document_id, content_hash)`.
 *
 * A chunk whose embedding failed is still persisted with a NULL embedding so
 * BM25 keeps serving it and `countChunksNeedingBackfill` can report it.
 * Logs carry only identifiers and counts, never document or chunk text.
 */

import { Effect } from "effect";

import {
  chunkDocumentVersion,
  CHUNKER_VERSION,
  sha256Hex,
} from "./chunk/index.ts";
import type {
  CitationAnchor,
  NormalizedDocumentVersion,
} from "./chunk/index.ts";
import { embedChunkTexts } from "./embedder.ts";
import type { EmbeddingWorkerConfig } from "./embedder.ts";
import {
  buildDocumentUpsert,
  buildDocumentVersionIdLookup,
  buildDocumentVersionInsert,
  buildDocumentVersionInsertGenerated,
  buildNamespaceRegistration,
} from "./schema.ts";
import type { SchemaQuery } from "./schema.ts";
import { toPgvectorLiteral } from "./search/pgvector.ts";
import type { PgPool } from "./shared/pg-transaction.ts";
import { withTransaction } from "./shared/pg-transaction.ts";

export interface IngestDocumentVersion extends NormalizedDocumentVersion {
  /** Stable within `(namespace, source)`. */
  externalId: string;
  /** e.g. `"file"`, `"git"`, `"url"`. */
  source: string;
  title?: string | null;
  url?: string | null;
}

const NAMESPACE_PATTERN = /^[\w.-]{1,128}$/u;
const HASH_PATTERN = /^[0-9a-f]{64}$/u;

/** Used when the version-bump upsert returns nothing because content is unchanged. */
export const buildDocumentCurrentVersionQuery = (
  namespace: string,
  source: string,
  externalId: string
): SchemaQuery => {
  if (!NAMESPACE_PATTERN.test(namespace)) {
    throw new TypeError(
      `ingest: invalid namespace ${JSON.stringify(namespace)}`
    );
  }
  if (typeof source !== "string" || source.length === 0) {
    throw new TypeError("ingest: source must be a non-empty string");
  }
  if (typeof externalId !== "string" || externalId.length === 0) {
    throw new TypeError("ingest: externalId must be a non-empty string");
  }
  return {
    params: [namespace, source, externalId],
    text: `SELECT id, version FROM document
WHERE namespace = $1 AND source = $2 AND external_id = $3`,
  };
};

/** History is append-only, so on conflict the chunks cite the existing row. */
export const buildDocumentVersionIdQuery = (
  documentId: string,
  version: number
): SchemaQuery => {
  if (typeof documentId !== "string" || documentId.length === 0) {
    throw new TypeError("ingest: documentId must be a non-empty string");
  }
  if (!Number.isInteger(version) || version < 1) {
    throw new TypeError(
      `ingest: version must be an integer >= 1, got ${String(version)}`
    );
  }
  return {
    params: [documentId, version],
    text: `SELECT id FROM document_version
WHERE document_id = $1 AND version = $2`,
  };
};

const readRowString = (value: unknown, label: string): string => {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`ingest: ${label} is not a non-empty string`);
  }
  return value;
};

const readRowVersion = (value: unknown, label: string): number => {
  let parsed = Number.NaN;
  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string" && /^\d+$/u.test(value)) {
    parsed = Number(value);
  }
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new TypeError(`ingest: ${label} is not a version integer >= 1`);
  }
  return parsed;
};

export interface ChunkUpsertRow {
  anchors: readonly CitationAnchor[];
  chunkId: string;
  chunkerVersion: string;
  contentHash: string;
  documentId: string;
  embedding: number[] | null;
  embeddingModel: string | null;
  idx: number;
  namespace: string;
  text: string;
  versionId: string;
}

/**
 * Unchanged text reactivates its existing row instead of duplicating it. A
 * failed re-embed keeps the previous embedding pair (COALESCE), and
 * `chunk_id` is never updated so citations stay stable across re-chunking.
 */
export const buildChunkUpsertQuery = (row: ChunkUpsertRow): SchemaQuery => {
  if ((row.embedding === null) !== (row.embeddingModel === null)) {
    throw new TypeError(
      `ingest: chunk ${row.chunkId} must carry embedding and model together or neither`
    );
  }
  if (
    typeof row.chunkerVersion !== "string" ||
    row.chunkerVersion.length === 0
  ) {
    throw new TypeError(
      `ingest: chunk ${row.chunkId} chunkerVersion must be a non-empty string`
    );
  }
  if (!HASH_PATTERN.test(row.contentHash)) {
    throw new TypeError(
      `ingest: chunk ${row.chunkId} contentHash must be a sha256 hex digest`
    );
  }
  if (!Number.isInteger(row.idx) || row.idx < 0) {
    throw new TypeError(
      `ingest: chunk ${row.chunkId} idx must be an integer >= 0`
    );
  }
  if (typeof row.text !== "string" || row.text.length === 0) {
    throw new TypeError(`ingest: chunk ${row.chunkId} text must be non-empty`);
  }
  if (!NAMESPACE_PATTERN.test(row.namespace)) {
    throw new TypeError(
      `ingest: chunk ${row.chunkId} has an invalid namespace`
    );
  }
  if (!Array.isArray(row.anchors)) {
    throw new TypeError(
      `ingest: chunk ${row.chunkId} anchors must be an array`
    );
  }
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
};

/**
 * Supersedes live chunks whose content hash is absent from the new version.
 * Keying on content hash stays correct when the chunker re-ids chunks.
 */
export const buildSupersedeChunksQuery = (
  documentId: string,
  keepContentHashes: string[]
): SchemaQuery => {
  if (typeof documentId !== "string" || documentId.length === 0) {
    throw new TypeError("ingest: documentId must be a non-empty string");
  }
  for (const hash of keepContentHashes) {
    if (!HASH_PATTERN.test(hash)) {
      throw new TypeError(
        `ingest: keep hashes must be sha256 hex digests, got ${JSON.stringify(hash)}`
      );
    }
  }
  return {
    params: [documentId, keepContentHashes],
    text: `UPDATE chunks
SET valid_to = now()
WHERE document_id = $1
  AND valid_to IS NULL
  AND NOT (content_hash = ANY($2))`,
  };
};

export type IngestLogEntry = Record<string, string | number | boolean | null>;

const noopLog = (_entry: IngestLogEntry): undefined => undefined;

export interface DocumentIngestOutcome {
  chunkerVersion: string;
  documentId: string;
  embeddedCount: number;
  failedChunks: { chunkId: string; reason: string }[];
  jobId: string | null;
  model: string;
  namespace: string;
  /** `"partial"` means some chunks await the re-embed backfill. */
  status: "ok" | "partial";
  totalChunks: number;
  versionId: string;
}

export interface IngestRunOptions {
  config: EmbeddingWorkerConfig;
  log?: (entry: IngestLogEntry) => void;
  jobId?: string;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Any database failure rolls back the whole version swap; embedding failures
 * do not, and are reported per chunk as `status: "partial"`.
 */
export const processDocumentVersion = async (
  pool: PgPool,
  doc: IngestDocumentVersion,
  options: IngestRunOptions
): Promise<DocumentIngestOutcome> => {
  const { config, jobId = null } = options;
  const log = options.log ?? noopLog;
  const contentHash = sha256Hex(doc.content);
  const chunks = await Effect.runPromise(
    chunkDocumentVersion(doc, { maxChars: config.maxChars })
  );
  log({
    bytes: doc.content.length,
    chunkerVersion: CHUNKER_VERSION,
    chunks: chunks.length,
    documentId: doc.documentId,
    event: "chunked",
    jobId,
    namespace: doc.namespace,
    versionId: doc.versionId,
  });
  const { embeddings, failures } = await embedChunkTexts(
    chunks.map((chunk) => chunk.text),
    config,
    options.sleep === undefined ? {} : { sleep: options.sleep }
  );
  log({
    documentId: doc.documentId,
    embedded: embeddings.size,
    event: "embedded",
    failed: failures.size,
    jobId,
    model: config.provider.model,
    provider: config.provider.name,
    versionId: doc.versionId,
  });
  const { documentId, versionId } = await withTransaction(
    pool,
    async (client) => {
      const registerNamespace = buildNamespaceRegistration(doc.namespace);
      await client.query(registerNamespace.text, registerNamespace.params);
      const documentUpsert = buildDocumentUpsert({
        content_hash: contentHash,
        external_id: doc.externalId,
        id: doc.documentId,
        namespace: doc.namespace,
        source: doc.source,
        ...(doc.title === undefined ? {} : { title: doc.title }),
        ...(doc.url === undefined ? {} : { url: doc.url }),
      });
      const upserted = await client.query(
        documentUpsert.text,
        documentUpsert.params
      );
      let storedDocumentId: string;
      let documentVersion: number;
      const [documentRow] = upserted.rows;
      if (documentRow === undefined) {
        // Unchanged content: the DO UPDATE guard filtered the upsert.
        const current = buildDocumentCurrentVersionQuery(
          doc.namespace,
          doc.source,
          doc.externalId
        );
        const selected = await client.query(current.text, current.params);
        const [row] = selected.rows;
        if (row === undefined) {
          throw new Error(
            `ingest: document ${doc.namespace}/${doc.source}/${doc.externalId} vanished between upsert and read`
          );
        }
        storedDocumentId = readRowString(row["id"], "document id");
        documentVersion = readRowVersion(row["version"], "document version");
      } else {
        storedDocumentId = readRowString(
          documentRow["id"],
          "document upsert id"
        );
        documentVersion = readRowVersion(
          documentRow["version"],
          "document upsert version"
        );
      }
      // A replay from a deleted git_source_manifest restarts per-file
      // version numbering, so a re-sync can recompute a version id that an
      // earlier epoch already recorded for another version of this
      // document. Postgres aborts the whole transaction when an insert
      // errors, so resolve the id up front instead of catching: an id
      // claimed by another version row goes straight to the generated-id
      // insert, and this exact row is cited as-is.
      const idLookup = buildDocumentVersionIdLookup(doc.versionId);
      const lookup = await client.query(idLookup.text, idLookup.params);
      const [claimedRow] = lookup.rows;
      let inserted: { rows: Record<string, unknown>[] };
      if (claimedRow === undefined) {
        const versionInsert = buildDocumentVersionInsert({
          content_hash: contentHash,
          document_id: storedDocumentId,
          id: doc.versionId,
          version: documentVersion,
        });
        inserted = await client.query(versionInsert.text, versionInsert.params);
      } else {
        const claimedDocumentId = readRowString(
          claimedRow["document_id"],
          "claimed version document id"
        );
        const claimedVersion = readRowVersion(
          claimedRow["version"],
          "claimed version number"
        );
        if (
          claimedDocumentId !== storedDocumentId ||
          claimedVersion !== documentVersion
        ) {
          // The id belongs to another version row: record this one under a
          // generated id.
          const generatedInsert = buildDocumentVersionInsertGenerated({
            content_hash: contentHash,
            document_id: storedDocumentId,
            version: documentVersion,
          });
          inserted = await client.query(
            generatedInsert.text,
            generatedInsert.params
          );
        } else {
          // This exact version row is already recorded; cite it.
          inserted = { rows: [claimedRow] };
        }
      }
      const [versionRow] = inserted.rows;
      let storedVersionId: string;
      if (versionRow === undefined) {
        // Version already recorded; cite the existing row.
        const existing = buildDocumentVersionIdQuery(
          storedDocumentId,
          documentVersion
        );
        const selected = await client.query(existing.text, existing.params);
        const [row] = selected.rows;
        if (row === undefined) {
          throw new Error(
            `ingest: document ${storedDocumentId} version ${documentVersion} vanished between insert and read`
          );
        }
        storedVersionId = readRowString(row["id"], "document version id");
      } else {
        // The row was recorded under the deterministic id, or a generated
        // one when a replay recomputed a claimed id; cite what the insert
        // returned, not what the payload proposed.
        storedVersionId = readRowString(
          versionRow["id"],
          "document version id"
        );
      }
      for (const [index, chunk] of chunks.entries()) {
        const embedding = embeddings.get(index) ?? null;
        const built = buildChunkUpsertQuery({
          anchors: chunk.anchors,
          chunkId: chunk.chunkId,
          chunkerVersion: chunk.chunkerVersion,
          contentHash: chunk.contentHash,
          documentId: storedDocumentId,
          embedding,
          embeddingModel: embedding === null ? null : config.provider.model,
          idx: chunk.idx,
          namespace: chunk.namespace,
          text: chunk.text,
          versionId: storedVersionId,
        });
        await client.query(built.text, built.params);
      }
      const supersede = buildSupersedeChunksQuery(
        storedDocumentId,
        chunks.map((chunk) => chunk.contentHash)
      );
      await client.query(supersede.text, supersede.params);
      return { documentId: storedDocumentId, versionId: storedVersionId };
    }
  );
  const failedChunks = [...failures.entries()]
    .toSorted(([a], [b]) => a - b)
    .map(([index, reason]) => {
      const chunk = chunks[index];
      return {
        chunkId: chunk === undefined ? "unknown" : chunk.chunkId,
        reason,
      };
    });
  log({
    documentId: doc.documentId,
    embedded: embeddings.size,
    event: "persisted",
    failed: failedChunks.length,
    jobId,
    namespace: doc.namespace,
    status: failedChunks.length === 0 ? "ok" : "partial",
    versionId,
  });
  return {
    chunkerVersion: CHUNKER_VERSION,
    documentId,
    embeddedCount: embeddings.size,
    failedChunks,
    jobId,
    model: config.provider.model,
    namespace: doc.namespace,
    status: failedChunks.length === 0 ? "ok" : "partial",
    totalChunks: chunks.length,
    versionId,
  };
};
