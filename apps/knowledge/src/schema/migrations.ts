import { Effect, Result, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";

import { knowledgeSchemaError } from "./errors.ts";
import type { KnowledgeSchemaError } from "./errors.ts";
import {
  LedgerPresentRowSchema,
  MigrationIdRowSchema,
  SchemaVersionRowSchema,
} from "./schema.ts";
import type { KnowledgeMigration } from "./schema.ts";

export { KNOWLEDGE_NAMESPACE_PATTERN } from "./schema.ts";

/**
 * Retrieval corpus. The trailing `ADD COLUMN IF NOT EXISTS` statements let a
 * database created before the migration ledger existed arrive at the same
 * shape in one pass.
 */
const CORPUS_SQL = `CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS knowledge_namespace (
  name TEXT PRIMARY KEY
    CHECK (name ~ '^[A-Za-z0-9_.-]{1,128}$'),
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS document (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  namespace TEXT NOT NULL REFERENCES knowledge_namespace(name),
  source TEXT NOT NULL CHECK (length(source) > 0),
  external_id TEXT NOT NULL CHECK (length(external_id) > 0),
  title TEXT,
  url TEXT,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  content_hash TEXT NOT NULL CHECK (length(content_hash) > 0),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (namespace, source, external_id)
);
CREATE TABLE IF NOT EXISTS document_version (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  document_id TEXT NOT NULL REFERENCES document(id) ON DELETE CASCADE,
  version INT NOT NULL CHECK (version >= 1),
  content_hash TEXT NOT NULL CHECK (length(content_hash) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (document_id, version)
);
CREATE TABLE IF NOT EXISTS chunks (
  chunk_id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  document_id TEXT NOT NULL REFERENCES document(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES document_version(id) ON DELETE CASCADE,
  namespace TEXT NOT NULL REFERENCES knowledge_namespace(name),
  idx INT NOT NULL DEFAULT 0 CHECK (idx >= 0),
  text TEXT NOT NULL,
  content_hash TEXT NOT NULL DEFAULT '' CHECK (length(content_hash) > 0),
  anchors JSONB NOT NULL DEFAULT '[]'::jsonb,
  embedding vector(384),
  embedding_model TEXT,
  chunker_version TEXT NOT NULL DEFAULT '' CHECK (length(chunker_version) > 0),
  valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  valid_to TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (document_id, content_hash)
);
CREATE INDEX IF NOT EXISTS chunks_namespace_active
  ON chunks (namespace) WHERE valid_to IS NULL;
CREATE INDEX IF NOT EXISTS document_tombstoned
  ON document (deleted_at) WHERE deleted_at IS NOT NULL;
ALTER TABLE chunks ADD COLUMN IF NOT EXISTS idx INT NOT NULL DEFAULT 0;
ALTER TABLE chunks ADD COLUMN IF NOT EXISTS content_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE chunks ADD COLUMN IF NOT EXISTS chunker_version TEXT NOT NULL DEFAULT '';
ALTER TABLE chunks ADD COLUMN IF NOT EXISTS valid_from TIMESTAMPTZ NOT NULL DEFAULT now();`;

/**
 * Ingest queue and its bookkeeping:
 * - `ingest_job`: claimed with `FOR UPDATE SKIP LOCKED` and leased via
 *   `heartbeat_at`; the UNIQUE `idempotency_key` makes duplicate event
 *   delivery collide instead of enqueueing twice.
 * - `ingest_source`: registered sources for the panel.
 * - `ingest_document`: published-version ledger. Not named `document`, which
 *   is the corpus table above.
 * - `git_source_manifest`: last synced commit and blob map per git source.
 */
const QUEUE_SQL = `CREATE TABLE IF NOT EXISTS ingest_job (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('document', 'document-version', 'source_sync')),
  idempotency_key TEXT NOT NULL UNIQUE,
  source_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'succeeded', 'retryable', 'dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  priority INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  result JSONB,
  worker_id TEXT,
  enqueued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ingest_job_claimable
  ON ingest_job (priority DESC, enqueued_at ASC, id ASC)
  WHERE status IN ('pending', 'retryable');
CREATE INDEX IF NOT EXISTS ingest_job_source_recent
  ON ingest_job (source_id, enqueued_at DESC);

CREATE TABLE IF NOT EXISTS ingest_source (
  source_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('github', 'file', 'url', 'web')),
  namespace TEXT NOT NULL,
  repo TEXT,
  ref TEXT,
  url TEXT,
  path TEXT,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ingest_document (
  document_id TEXT PRIMARY KEY,
  namespace TEXT NOT NULL,
  source_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  title TEXT,
  commit_ref TEXT,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  provenance JSONB NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (namespace, source_id, external_id, version_id)
);
CREATE INDEX IF NOT EXISTS document_source
  ON ingest_document (source_id);

CREATE TABLE IF NOT EXISTS git_source_manifest (
  source_key TEXT PRIMARY KEY,
  commit_sha TEXT,
  entries JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);`;

/** Both channels index live chunks only (ADR-002 D7). */
const CHANNEL_SQL = `CREATE EXTENSION IF NOT EXISTS pg_textsearch;
CREATE INDEX IF NOT EXISTS chunks_text_bm25
  ON chunks USING bm25 (text)
  WITH (text_config = 'english')
  WHERE valid_to IS NULL;
CREATE INDEX IF NOT EXISTS chunks_embedding_hnsw
  ON chunks USING hnsw (embedding vector_cosine_ops)
  WHERE valid_to IS NULL AND embedding IS NOT NULL;`;

/**
 * Applied in id order, each once. Append a new migration; never edit a shipped
 * one, because a database that already recorded it will not run the edit.
 * Migration 1 is idempotent so one statement set adopts both a fresh database
 * and one created before the ledger existed, and drops a claim index for a
 * queue status nothing sets.
 */
export const KNOWLEDGE_MIGRATIONS: readonly KnowledgeMigration[] = [
  {
    id: 1,
    name: "knowledge-core",
    sql: `${CORPUS_SQL}
${QUEUE_SQL}
${CHANNEL_SQL}
DROP INDEX IF EXISTS ingest_job_claim;`,
  },
  {
    // No deployment configures a real embedding provider, so every stored
    // vector is from the fake provider. The honest tag keeps the vector
    // channel and a future re-embed from trusting them.
    id: 2,
    name: "retag-fake-embeddings",
    sql: `UPDATE chunks SET embedding_model = 'fake/384'
WHERE embedding IS NOT NULL AND embedding_model NOT LIKE 'fake/%';`,
  },
  {
    // A finished job no longer needs the document text, and keeping it would
    // retain private content after the work is done.
    id: 3,
    name: "drop-finished-job-content",
    sql: `UPDATE ingest_job SET payload = payload #- '{documentVersion,content}'
WHERE status IN ('succeeded', 'dead') AND payload ? 'documentVersion';`,
  },
  {
    id: 4,
    name: "document-version-commit",
    sql: `ALTER TABLE document_version ADD COLUMN IF NOT EXISTS commit_sha TEXT;
UPDATE document_version AS v
SET commit_sha = ledger.commit_ref
FROM document AS d
JOIN (
  SELECT DISTINCT ON (namespace, external_id, version_id, content_hash)
    namespace, external_id, version_id, content_hash, commit_ref
  FROM ingest_document
  WHERE commit_ref IS NOT NULL
  ORDER BY namespace, external_id, version_id, content_hash, published_at DESC, document_id DESC
) AS ledger ON ledger.namespace = d.namespace AND ledger.external_id = d.external_id
WHERE d.id = v.document_id AND d.source = 'git' AND v.commit_sha IS NULL
  AND ledger.version_id = v.id AND ledger.content_hash = v.content_hash;`,
  },
  {
    // The ledger prune drops commit_ref after 14 days, so older git versions
    // never received migration 4. The blob URL still carries the commit.
    id: 5,
    name: "document-version-commit-from-url",
    sql: `UPDATE document_version AS v
SET commit_sha = substring(d.url from '/blob/([a-fA-F0-9]{7,64})/')
FROM document AS d
WHERE d.id = v.document_id AND d.source = 'git' AND v.commit_sha IS NULL
  AND d.url ~ '^https://github.com/.+/blob/[a-fA-F0-9]{7,64}/';`,
  },
  {
    // Personal tooling was published as knowledge. Tombstone it on boot so
    // search stops returning ingest scripts without a manual re-index.
    id: 6,
    name: "tombstone-personal-tooling",
    sql: `UPDATE document
SET deleted_at = COALESCE(deleted_at, now()), updated_at = now()
WHERE namespace = 'personal' AND deleted_at IS NULL
  AND (
    external_id = 'tools' OR external_id LIKE 'tools/%' OR external_id LIKE '%/tools/%'
    OR external_id ~* '\\.(py|ts|tsx|js|mjs|cjs|sh|bash|rb|go|rs|java|kt)$'
  );
UPDATE chunks
SET valid_to = now()
WHERE valid_to IS NULL
  AND document_id IN (
    SELECT id FROM document
    WHERE namespace = 'personal' AND deleted_at IS NOT NULL
      AND (
        external_id = 'tools' OR external_id LIKE 'tools/%' OR external_id LIKE '%/tools/%'
        OR external_id ~* '\\.(py|ts|tsx|js|mjs|cjs|sh|bash|rb|go|rs|java|kt)$'
      )
  );`,
  },
];

/** The schema version this build needs; recorded in eval provenance. */
export const KNOWLEDGE_SCHEMA_VERSION = Math.max(
  ...KNOWLEDGE_MIGRATIONS.map((migration) => migration.id)
);

export const KNOWLEDGE_MIGRATION_LEDGER_SQL = `CREATE TABLE IF NOT EXISTS knowledge_schema_migration (
  id INT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

/**
 * The driver prepares one statement per Parse, and PostgreSQL refuses a
 * prepared statement that holds several commands, so a migration's text is
 * split at its statement boundaries before execution. The `sql` constant
 * stays the single record of what the migration says.
 */
export const splitMigrationStatements = (sql: string): readonly string[] =>
  sql.split(/;\s*/u).filter((statement) => statement.length > 0);

const decodeMigrationIds = Schema.decodeUnknownResult(
  Schema.Array(MigrationIdRowSchema)
);
const decodeLedgerPresence = Schema.decodeUnknownResult(
  Schema.Array(LedgerPresentRowSchema)
);
const decodeSchemaVersion = Schema.decodeUnknownResult(
  Schema.Array(SchemaVersionRowSchema)
);

const ledgerError = (issue: { readonly message: string }) =>
  knowledgeSchemaError("ledger", issue.message);

/**
 * Applies pending migrations in one transaction. The transaction-scoped
 * advisory lock serializes concurrent ingest replicas; a waiter then finds
 * the winner's ledger rows and applies nothing. Index builds and lock waits
 * may outlast the pool's statement timeout, so it is lifted here. Returns the
 * applied ids.
 */
export const migrateKnowledgeSchema: Effect.Effect<
  readonly number[],
  KnowledgeSchemaError | SqlError,
  SqlClient.SqlClient
> = Effect.gen(function* migrate() {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* applyPending() {
      yield* sql.unsafe("SET LOCAL statement_timeout = 0");
      yield* sql.unsafe(
        "SELECT pg_advisory_xact_lock(hashtext('knowledge_schema_migration'))"
      );
      yield* sql.unsafe(KNOWLEDGE_MIGRATION_LEDGER_SQL);
      const rows = yield* sql.unsafe<Record<string, unknown>>(
        "SELECT id FROM knowledge_schema_migration"
      );
      const appliedRows = yield* Effect.fromResult(
        Result.mapError(decodeMigrationIds(rows), ledgerError)
      );
      const applied = new Set(appliedRows.map((row) => row.id));
      const pending = KNOWLEDGE_MIGRATIONS.filter(
        (migration) => !applied.has(migration.id)
      ).toSorted((a, b) => a.id - b.id);
      for (const migration of pending) {
        for (const statement of splitMigrationStatements(migration.sql)) {
          yield* sql.unsafe(statement);
        }
        yield* sql.unsafe(
          "INSERT INTO knowledge_schema_migration (id, name) VALUES ($1, $2)",
          [migration.id, migration.name]
        );
      }
      return pending.map((migration) => migration.id);
    })
  );
});

/**
 * Highest applied migration id; 0 before ingest has migrated anything. The
 * caller supplies the driver, so retrieval can ask over its own `pg` pool.
 */
export const readSchemaVersionWith = <E, R>(
  query: (
    text: string
  ) => Effect.Effect<readonly Record<string, unknown>[], E, R>
): Effect.Effect<number, KnowledgeSchemaError | E, R> =>
  Effect.gen(function* readVersion() {
    const ledger = yield* query(
      "SELECT to_regclass('knowledge_schema_migration') IS NOT NULL AS present"
    );
    const ledgerRows = yield* Effect.fromResult(
      Result.mapError(decodeLedgerPresence(ledger), ledgerError)
    );
    if (ledgerRows[0]?.present !== true) {
      return 0;
    }
    const version = yield* query(
      "SELECT COALESCE(max(id), 0) AS version FROM knowledge_schema_migration"
    );
    const versionRows = yield* Effect.fromResult(
      Result.mapError(decodeSchemaVersion(version), ledgerError)
    );
    return versionRows[0]?.version ?? 0;
  });

export const readKnowledgeSchemaVersion: Effect.Effect<
  number,
  KnowledgeSchemaError | SqlError,
  SqlClient.SqlClient
> = Effect.gen(function* readVersion() {
  const sql = yield* SqlClient.SqlClient;
  return yield* readSchemaVersionWith((text) =>
    sql.unsafe<Record<string, unknown>>(text)
  );
});
