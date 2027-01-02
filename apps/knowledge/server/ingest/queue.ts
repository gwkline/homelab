/**
 * Pure queue core (ADR-002 D5): SQL, idempotency keys, and backoff math. No
 * I/O; `PgIngestStore` executes it and `MemoryIngestStore` mirrors the same
 * state machine. The tables are defined in `knowledge/src/schema/migrations.ts`.
 *
 * `document` jobs carry identity only and the worker fetches content;
 * `document-version` jobs carry their own content. `ingest_document`'s UNIQUE
 * identity makes stale-claim re-runs land on the same row.
 */

import { createHash, randomUUID } from "node:crypto";

import { Schema } from "effect";

import type {
  IngestRequestInput,
  JobKind,
  JobState,
  SourceKind,
} from "./store.ts";

/** Namespace of the personal backlog; its drained items are kept for audit. */
export const PERSONAL_NAMESPACE = "personal";

export const INGEST_TABLE = "ingest_job";

/** Backlog rows are never pruned, so deleting their source removes them all,
 * running ones too: one left behind would answer an identical resubmission. */
const BACKLOG_JOB = `j.kind = 'document-version' AND j.namespace = '${PERSONAL_NAMESPACE}'`;
export const SOURCE_TABLE = "ingest_source";
export const DOCUMENT_TABLE = "ingest_document";
export const MANIFEST_TABLE = "git_source_manifest";

// The enumerated columns are Schemas, not bare string tuples, so a store
// decodes a value it read rather than asserting a type the database cannot
// guarantee. The literal arrays stay exported for the OpenAPI contract, which
// spells enums as tuples.
export const JobStateSchema = Schema.Literals([
  "pending",
  "running",
  "succeeded",
  "retryable",
  "dead",
] satisfies readonly JobState[]);
export const JOB_STATES = JobStateSchema.literals;

export const JobKindSchema = Schema.Literals([
  "document",
  "document-version",
  "source_sync",
] satisfies readonly JobKind[]);
export const JOB_KINDS = JobKindSchema.literals;

export const SourceKindSchema = Schema.Literals([
  "github",
  "file",
  "url",
  "web",
] satisfies readonly SourceKind[]);
export const SOURCE_KINDS = SourceKindSchema.literals;

/** Claimable states: fresh work plus retries whose backoff elapsed. */
export const ClaimableJobStateSchema = Schema.Literals([
  "pending",
  "retryable",
] satisfies readonly JobState[]);
export const CLAIMABLE_STATES = ClaimableJobStateSchema.literals;

export const STALE_RECOVERY_MESSAGE =
  "claim lease expired; recovered for retry";

/** New job ids are app-generated so every store produces the same shape. */
export const newJobId = (): string => `job_${randomUUID()}`;

const hashHex = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

/** Deterministic document id, so a version identity maps to one row in every store. */
export const documentIdFor = (
  namespace: string,
  sourceId: string,
  externalId: string,
  versionId: string
): string =>
  `doc_${hashHex(
    `document|${namespace}|${sourceId}|${externalId}|${versionId}`
  ).slice(0, 40)}`;

/**
 * Default idempotency key over (source, namespace, externalId, versionId,
 * contentHash): redelivery collides, any version or content change is new.
 */
export const deriveIngestIdempotencyKey = (
  request: IngestRequestInput
): string =>
  `docevt_${hashHex(
    [
      request.source.sourceId,
      request.namespace,
      request.externalId,
      request.version.versionId,
      request.contentHash,
    ].join("|")
  )}`;

/** Key for source resync jobs (unique per enqueue; dedupe is state-based). */
export const newSyncIdempotencyKey = (sourceId: string): string =>
  `sync_${sourceId}_${randomUUID()}`;

/**
 * Deterministic job id for a document version. Content is part of the digest
 * because changed content under the same version id is a new event.
 */
export const documentVersionJobId = (payload: {
  content: string;
  documentId: string;
  versionId: string;
}): string => {
  const digest = createHash("sha256")
    .update(
      `${payload.documentId}|${payload.versionId}|${hashHex(payload.content)}`,
      "utf-8"
    )
    .digest("hex")
    .slice(0, 40);
  return `dv_${digest}`;
};

/** Idempotency key for a document-version event; identical re-emits dedupe. */
export const deriveDocumentVersionKey = (payload: {
  content: string;
  documentId: string;
  externalId: string;
  namespace: string;
  versionId: string;
}): string =>
  `dvv_${hashHex(
    [
      payload.documentId,
      payload.namespace,
      payload.externalId,
      payload.versionId,
      hashHex(payload.content),
    ].join("|")
  )}`;

/**
 * Exponential backoff for 1-based `attempts`: base, doubling, bounded by the
 * configured ceiling. The bounds are the retry policy the caller set, not a
 * clamp on a measurement, so the delay is always the scheduled value.
 */
export const retryDelaySeconds = (
  attempts: number,
  baseMs: number,
  maxMs: number
): number => {
  // Attempts are 1-based; a zero from a caller still earns the base delay.
  const count = Math.trunc(attempts);
  const exponent = count > 1 ? count - 1 : 0;
  const delayMs = baseMs * 2 ** exponent;
  return (delayMs > maxMs ? maxMs : delayMs) / 1000;
};

/**
 * Single-statement claim: SKIP LOCKED keeps concurrent workers off the same
 * rows, and the UPDATE makes claim + lease atomic without a transaction.
 */
export const CLAIM_SQL = `UPDATE ${INGEST_TABLE} SET
  status = 'running',
  attempts = attempts + 1,
  worker_id = $1,
  heartbeat_at = now(),
  started_at = COALESCE(started_at, now())
WHERE id IN (
  SELECT id FROM ${INGEST_TABLE}
  WHERE status IN ('pending', 'retryable') AND available_at <= now()
  ORDER BY priority DESC, enqueued_at ASC, id ASC
  LIMIT $2
  FOR UPDATE SKIP LOCKED
)
RETURNING id, kind, payload, attempts, max_attempts, source_id, namespace, started_at`;

/**
 * A finished job keeps its metadata but not the document text it carried:
 * the corpus already holds it, and payloads would otherwise grow without
 * bound.
 */
const DROP_CONTENT = "payload #- '{documentVersion,content}'";

/** Reset leases that expired; dead-letter jobs that already exhausted attempts. */
export const RECOVER_STALE_SQL = `UPDATE ${INGEST_TABLE} SET
  status = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'pending' END,
  payload = CASE WHEN attempts >= max_attempts THEN ${DROP_CONTENT} ELSE payload END,
  worker_id = NULL,
  error = $2,
  heartbeat_at = NULL
WHERE status = 'running' AND heartbeat_at < now() - make_interval(secs => $1)
RETURNING id`;

/** Complete only if the caller still owns the claim (worker_id + running). */
export const COMPLETE_SQL = `UPDATE ${INGEST_TABLE} SET
  status = 'succeeded',
  payload = ${DROP_CONTENT},
  result = $2::jsonb,
  error = NULL,
  finished_at = now()
WHERE id = $1 AND worker_id = $3 AND status = 'running'
RETURNING id`;

/**
 * Retry with backoff or dead-letter once attempts are exhausted, decided
 * inside the statement so a concurrent recovery cannot race the decision.
 */
export const FAIL_SQL = `UPDATE ${INGEST_TABLE} SET
  status = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'retryable' END,
  payload = CASE WHEN attempts >= max_attempts THEN ${DROP_CONTENT} ELSE payload END,
  error = $2,
  finished_at = CASE WHEN attempts >= max_attempts THEN now() ELSE finished_at END,
  available_at = CASE WHEN attempts >= max_attempts THEN available_at
    ELSE now() + make_interval(secs => $3) END,
  worker_id = NULL
WHERE id = $1 AND worker_id = $4 AND status = 'running'
RETURNING status`;

/**
 * Deletes finished jobs older than `$1` days, except each source's latest
 * succeeded and dead job, which the source list reads for its last sync and
 * last error, and personal backlog items, which are the audit trail.
 */
export const PRUNE_FINISHED_SQL = `DELETE FROM ${INGEST_TABLE}
WHERE status IN ('succeeded', 'dead')
  AND finished_at < now() - make_interval(days => $1)
  AND NOT (kind = 'document-version' AND namespace = '${PERSONAL_NAMESPACE}')
  AND id <> ALL (ARRAY(
    SELECT DISTINCT ON (source_id, status) id FROM ${INGEST_TABLE}
    WHERE status IN ('succeeded', 'dead')
    ORDER BY source_id, status, finished_at DESC NULLS LAST, id
  ))
RETURNING id`;

/** Personal backlog items, newest first; null filters match everything. */
export const LIST_BACKLOG_SQL = `SELECT id, source_id, status, attempts, error,
  enqueued_at, finished_at,
  payload #>> '{documentVersion,externalId}' AS external_id,
  payload #>> '{documentVersion,provenance,path}' AS path,
  payload #>> '{documentVersion,provenance,contentHash}' AS content_hash
FROM ${INGEST_TABLE}
WHERE kind = 'document-version' AND namespace = '${PERSONAL_NAMESPACE}'
  AND ($1::text IS NULL OR source_id = $1)
  AND ($2::text IS NULL OR payload #>> '{documentVersion,externalId}' = $2)
  AND ($3::text IS NULL OR status = $3)
ORDER BY enqueued_at DESC, id DESC
LIMIT $4`;

// One history scan per snapshot (~41–71 ms for 250k synthetic completed jobs).
// Any supporting indexes should be built concurrently, outside ingest startup.
export const BACKLOG_METRICS_SQL = `SELECT
  (count(*) FILTER (WHERE status IN ('pending', 'running', 'retryable')))::text AS depth,
  extract(epoch FROM min(enqueued_at) FILTER (
    WHERE status IN ('pending', 'running', 'retryable')
  ))::double precision AS oldest_outstanding_seconds,
  extract(epoch FROM max(finished_at) FILTER (
    WHERE status = 'succeeded'
  ))::double precision AS last_success_seconds
FROM ${INGEST_TABLE}
WHERE kind = 'document-version' AND namespace = '${PERSONAL_NAMESPACE}'
  AND status <> 'dead'`;

export const HEARTBEAT_SQL = `UPDATE ${INGEST_TABLE} SET heartbeat_at = now()
WHERE id = ANY($1::text[]) AND worker_id = $2 AND status = 'running'`;

/** Idempotent enqueue: a duplicate key returns the existing job instead of erroring. */
export const ENQUEUE_JOB_SQL = `WITH source_gate AS (
  SELECT 1 WHERE NOT $9::boolean
  UNION ALL
  SELECT 1 FROM (
    SELECT source_id FROM ${SOURCE_TABLE} WHERE $9 AND source_id = $4 AND namespace = $5
    FOR KEY SHARE
  ) registered
), ins AS (
  INSERT INTO ${INGEST_TABLE}
    (id, kind, idempotency_key, source_id, namespace, payload, priority, max_attempts)
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM ${INGEST_TABLE} j WHERE j.id = $1 AND j.idempotency_key = 'retired_' || j.id
  ) THEN gen_random_uuid()::text ELSE $1 END, $2, $3, $4, $5, $6::jsonb, $7, $8
  FROM source_gate
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id, kind, status, source_id, namespace, idempotency_key,
            attempts, max_attempts, priority, error, result, payload,
            enqueued_at, started_at, finished_at
)
SELECT i.*, FALSE AS duplicate FROM ins i
UNION ALL
SELECT j.id, j.kind, j.status, j.source_id, j.namespace, j.idempotency_key,
       j.attempts, j.max_attempts, j.priority, j.error, j.result, j.payload,
       j.enqueued_at, j.started_at, j.finished_at, TRUE AS duplicate
FROM ${INGEST_TABLE} j
WHERE j.idempotency_key = $3
  AND EXISTS (SELECT 1 FROM source_gate)
  AND NOT EXISTS (SELECT 1 FROM ins)`;

/** Upsert the source registry entry for an ingest request's source. */
export const SOURCE_UPSERT_SQL = `INSERT INTO ${SOURCE_TABLE}
  (source_id, kind, namespace, repo, ref, url, path)
VALUES ($1, $2, $3, $4, $5, $6, $7)
ON CONFLICT (source_id) DO UPDATE SET
  kind = EXCLUDED.kind,
  namespace = EXCLUDED.namespace,
  repo = EXCLUDED.repo,
  ref = EXCLUDED.ref,
  url = EXCLUDED.url,
  path = EXCLUDED.path,
  updated_at = now()`;

export const SOURCE_BY_ID_SQL = `SELECT source_id, kind, namespace, repo, ref, url, path
FROM ${SOURCE_TABLE}
WHERE source_id = $1`;

// One writable statement: a namespace mismatch changes nothing, and readers
// cannot see the source disappear before its citations are tombstoned.
export const DELETE_SOURCE_SQL = `WITH removed AS (
  DELETE FROM ${SOURCE_TABLE}
  WHERE source_id = $1 AND namespace = $2
    AND url IS NOT DISTINCT FROM $3 AND ref IS NOT DISTINCT FROM $4
    AND repo IS NOT DISTINCT FROM $6
  RETURNING source_id, namespace, kind
), tombstoned AS (
  UPDATE document d SET deleted_at = now(), updated_at = now()
  FROM removed s
  WHERE d.namespace = s.namespace AND d.deleted_at IS NULL
    AND (d.source = s.kind OR (s.kind = 'github' AND d.source = 'git')
      OR (s.kind = 'web' AND d.source = 'url'))
    AND EXISTS (
      SELECT 1 FROM ${DOCUMENT_TABLE} i
      WHERE i.namespace = d.namespace AND i.external_id = d.external_id
        AND i.source_id = s.source_id AND i.content_hash = d.content_hash
    )
  RETURNING d.id
), superseded AS (
  UPDATE chunks c SET valid_to = now()
  FROM tombstoned d WHERE c.document_id = d.id AND c.valid_to IS NULL
), manifests AS (
  DELETE FROM ${MANIFEST_TABLE} WHERE source_key = $5 AND EXISTS (SELECT 1 FROM removed)
), ledger AS (
  DELETE FROM ${DOCUMENT_TABLE} i USING removed s
  WHERE i.source_id = s.source_id AND i.namespace = s.namespace
), cleared AS (
  DELETE FROM ${INGEST_TABLE} j USING removed s
  WHERE j.source_id = s.source_id AND j.namespace = s.namespace
    AND (j.status IN ('succeeded', 'dead')
      OR ${BACKLOG_JOB})
), retired AS (
  UPDATE ${INGEST_TABLE} j
  SET status = 'dead', error = 'source deleted', finished_at = now(),
    idempotency_key = 'retired_' || j.id,
    payload = payload #- '{documentVersion,content}'
  FROM removed s
  WHERE j.source_id = s.source_id AND j.namespace = s.namespace
    AND j.status IN ('pending', 'retryable') AND NOT (${BACKLOG_JOB})
)
SELECT source_id, (SELECT count(*)::int FROM tombstoned) AS documents_tombstoned
FROM removed`;

/** Register a source row only when absent (never overwrites a richer row). */
export const SOURCE_INSERT_IF_MISSING_SQL = `INSERT INTO ${SOURCE_TABLE}
  (source_id, kind, namespace, repo, ref, url, path)
VALUES ($1, $2, $3, $4, $5, $6, $7)
ON CONFLICT (source_id) DO NOTHING`;

export const JOB_SELECT_COLUMNS = `id, kind, status, source_id, namespace,
  idempotency_key, attempts, max_attempts, priority, error, result, payload,
  enqueued_at, started_at, finished_at`;

export const JOB_BY_ID_SQL = `SELECT ${JOB_SELECT_COLUMNS}
FROM ${INGEST_TABLE}
WHERE id = $1`;

export const ACTIVE_SYNC_JOB_SQL = `SELECT ${JOB_SELECT_COLUMNS}
FROM ${INGEST_TABLE}
WHERE kind = 'source_sync' AND source_id = $1 AND namespace = $2
  AND status IN ('pending', 'running', 'retryable')
ORDER BY enqueued_at DESC, id ASC
LIMIT 1`;

/** Panel source list: counts, last sync, last terminal failure, active job. */
export const SOURCE_LIST_SQL = `SELECT s.source_id, s.kind, s.namespace, s.repo, s.ref, s.url, s.path,
  COALESCE((
    SELECT SUM(d.chunk_count) FROM ${DOCUMENT_TABLE} d
    WHERE d.source_id = s.source_id AND d.namespace = s.namespace
  ), 0)::text AS chunk_count,
  (
    SELECT COUNT(*) FROM ${DOCUMENT_TABLE} d
    WHERE d.source_id = s.source_id AND d.namespace = s.namespace
  )::text AS document_count,
  (
    SELECT MAX(j.finished_at) FROM ${INGEST_TABLE} j
    WHERE j.source_id = s.source_id AND j.namespace = s.namespace AND j.status = 'succeeded'
  ) AS last_sync_at,
  (
    SELECT json_build_object('at', j.finished_at, 'message', j.error)
    FROM ${INGEST_TABLE} j
    WHERE j.source_id = s.source_id AND j.namespace = s.namespace AND j.status = 'dead' AND j.error IS NOT NULL
    ORDER BY j.enqueued_at DESC, j.id ASC
    LIMIT 1
  ) AS last_error,
  (
    SELECT json_build_object('jobId', j.id, 'status', j.status, 'startedAt', j.started_at)
    FROM ${INGEST_TABLE} j
    WHERE j.source_id = s.source_id AND j.namespace = s.namespace AND j.status IN ('pending', 'running', 'retryable')
    ORDER BY j.enqueued_at DESC, j.id ASC
    LIMIT 1
  ) AS current_job
FROM ${SOURCE_TABLE} s
WHERE ($1::text IS NULL OR s.namespace = $1)
ORDER BY s.source_id ASC`;

/** Publish is a no-op when the version identity already exists. */
export const PUBLISH_DOCUMENT_SQL = `INSERT INTO ${DOCUMENT_TABLE}
  (document_id, namespace, source_id, external_id, version_id, content_hash,
   title, commit_ref, chunk_count, provenance)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
ON CONFLICT (namespace, source_id, external_id, version_id) DO NOTHING
RETURNING document_id`;

export const LOAD_MANIFEST_SQL = `SELECT commit_sha, entries
FROM ${MANIFEST_TABLE}
WHERE source_key = $1`;

export const SAVE_MANIFEST_SQL = `INSERT INTO ${MANIFEST_TABLE}
  (source_key, commit_sha, entries)
VALUES ($1, $2, $3::jsonb)
ON CONFLICT (source_key) DO UPDATE SET
  commit_sha = EXCLUDED.commit_sha,
  entries = EXCLUDED.entries,
  updated_at = now()`;

export const PING_SQL = "SELECT 1 AS ok";

/** Live corpus documents published under one registered source. */
export const LIVE_SOURCE_DOCUMENTS_SQL = `SELECT DISTINCT d.id, d.external_id
FROM document d
JOIN ${DOCUMENT_TABLE} i
  ON i.namespace = d.namespace AND i.external_id = d.external_id
WHERE i.source_id = $1 AND d.namespace = $2 AND d.deleted_at IS NULL
ORDER BY d.external_id ASC, d.id ASC`;

export const TOMBSTONE_DOCUMENT_SQL = `UPDATE document
SET deleted_at = COALESCE(deleted_at, now()), updated_at = now()
WHERE id = $1 AND deleted_at IS NULL
RETURNING id`;

export const SUPERSEDE_DOCUMENT_CHUNKS_SQL = `UPDATE chunks
SET valid_to = now()
WHERE document_id = $1 AND valid_to IS NULL`;
