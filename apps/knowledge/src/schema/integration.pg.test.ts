import { createHash } from "node:crypto";

import { it } from "@effect/vitest";
import { fromSqlError } from "@homelab/pg/errors";
import { testConfig } from "@homelab/pg/fake";
import { layer as liveLayer } from "@homelab/pg/live";
import { Effect, Redacted, Result, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { isSqlError } from "effect/sql/SqlError";
import { assert } from "vitest";

import {
  buildChunkReactivateCurrent,
  buildChunkSupersede,
  buildChunkUpsert,
  buildDocumentRestore,
  buildDocumentTombstone,
  buildDocumentUpsert,
  buildDocumentVersionInsert,
  buildNamespaceRegistration,
  KNOWLEDGE_MIGRATIONS,
  KNOWLEDGE_SCHEMA_VERSION,
  migrateKnowledgeSchema,
  readKnowledgeSchemaVersion,
  splitMigrationStatements,
} from "./index.ts";
import type { ChunkUpsertInput } from "./index.ts";

const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

const hasLiveDb = Boolean(process.env["DATABASE_URL"]);
const SCRATCH_SCHEMA = "knowledge_schema_test_56";
const NAMESPACE = "k56-test";

const unitVector384 = (index: number): string =>
  `[${Array.from({ length: 384 }, (_, i) => (i === index ? 1 : 0)).join(",")}]`;

const configFor = (databaseUrl: string) => {
  const url = new URL(databaseUrl);
  url.searchParams.set("options", `-c search_path=${SCRATCH_SCHEMA},public`);
  return testConfig({
    maxConnections: 4,
    minConnections: 0,
    url: Redacted.make(url.toString()),
  });
};

const withLive = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(liveLayer(configFor(process.env["DATABASE_URL"] ?? "")))
  );

const text = (row: Record<string, unknown>, key: string): string =>
  String(row[key] ?? "");

const integer = (row: Record<string, unknown>, key: string): number =>
  Number(row[key] ?? 0);

const sqlStateOf = (error: unknown): string | null =>
  isSqlError(error) ? fromSqlError(error).sqlState : null;

const decodeAnchors = Schema.decodeUnknownResult(Schema.Array(Schema.Unknown));

it.effect.skipIf(!hasLiveDb)(
  "integration: migrate from empty PostgreSQL 18 and exercise insert/update/delete invariants",
  () =>
    withLive(
      Effect.gen(function* run() {
        const sql = yield* SqlClient.SqlClient;
        // Extensions live in public so dropping the scratch schema can never
        // remove them.
        yield* sql.withTransaction(
          Effect.gen(function* extensions() {
            yield* sql.unsafe(
              "SELECT pg_advisory_xact_lock(hashtext('knowledge_schema_migration'))"
            );
            yield* sql.unsafe(
              "CREATE EXTENSION IF NOT EXISTS vector SCHEMA public"
            );
            yield* sql.unsafe(
              "CREATE EXTENSION IF NOT EXISTS pg_textsearch SCHEMA public"
            );
          })
        );

        // --- From-empty migration ------------------------------------------
        yield* sql.unsafe(`DROP SCHEMA IF EXISTS ${SCRATCH_SCHEMA} CASCADE`);
        yield* sql.unsafe(`CREATE SCHEMA ${SCRATCH_SCHEMA}`);
        assert.deepEqual(
          yield* migrateKnowledgeSchema,
          KNOWLEDGE_MIGRATIONS.map((migration) => migration.id)
        );
        assert.equal(
          yield* readKnowledgeSchemaVersion,
          KNOWLEDGE_SCHEMA_VERSION
        );
        assert.deepEqual(
          yield* migrateKnowledgeSchema,
          [],
          "a second run applies nothing"
        );

        const tables = yield* sql.unsafe<Record<string, unknown>>(
          `SELECT table_name FROM information_schema.tables
           WHERE table_schema = $1 AND table_type = 'BASE TABLE'
           ORDER BY table_name`,
          [SCRATCH_SCHEMA]
        );
        assert.deepEqual(
          tables.map((row) => text(row, "table_name")),
          [
            "chunks",
            "document",
            "document_version",
            "git_source_manifest",
            "ingest_document",
            "ingest_job",
            "ingest_source",
            "knowledge_namespace",
            "knowledge_schema_migration",
          ],
          "migration from empty must create the corpus and the queue"
        );

        const constraints = yield* sql.unsafe<Record<string, unknown>>(
          `SELECT conname FROM pg_constraint c
           JOIN pg_class rel ON c.conrelid = rel.oid
           JOIN pg_namespace n ON rel.relnamespace = n.oid
           WHERE n.nspname = $1`,
          [SCRATCH_SCHEMA]
        );
        const constraintNames = new Set(
          constraints.map((row) => text(row, "conname"))
        );
        for (const expected of [
          "knowledge_namespace_pkey",
          "document_pkey",
          "document_namespace_source_external_id_key",
          "document_version_pkey",
          "document_version_document_id_version_key",
          "chunks_pkey",
          "chunks_document_id_content_hash_key",
          "ingest_job_pkey",
          "document_namespace_fkey",
          "document_version_document_id_fkey",
          "chunks_document_id_fkey",
          "chunks_version_id_fkey",
          "chunks_namespace_fkey",
          "ingest_job_status_check",
          "ingest_job_idempotency_key_key",
        ]) {
          assert.ok(
            constraintNames.has(expected),
            `missing constraint ${expected}; got ${[...constraintNames].join(", ")}`
          );
        }

        const indexes = yield* sql.unsafe<Record<string, unknown>>(
          "SELECT indexname FROM pg_indexes WHERE schemaname = $1",
          [SCRATCH_SCHEMA]
        );
        const indexNames = new Set(
          indexes.map((row) => text(row, "indexname"))
        );
        for (const index of [
          "chunks_namespace_active",
          "document_tombstoned",
          "ingest_job_claimable",
          "chunks_embedding_hnsw",
          "chunks_text_bm25",
        ]) {
          assert.ok(indexNames.has(index), `missing index ${index}`);
        }
        const bm25 = yield* sql.unsafe<Record<string, unknown>>(
          `SELECT indexdef FROM pg_indexes
           WHERE schemaname = $1 AND indexname = 'chunks_text_bm25'`,
          [SCRATCH_SCHEMA]
        );
        const definition = text(bm25[0] ?? {}, "indexdef");
        assert.match(definition, /USING bm25/u);
        assert.match(definition, /text_config\s*=\s*'?english'?/u);
        assert.match(definition, /WHERE[\s(]*valid_to IS NULL/u);

        // --- Insert path (namespace → document → version → chunks) ---------
        yield* yield* buildNamespaceRegistration({ namespace: NAMESPACE });
        const docUpsertV1 = yield* yield* buildDocumentUpsert({
          contentHash: sha256("v1 body"),
          externalId: "docs/k56.md",
          id: "k56-doc",
          namespace: NAMESPACE,
          source: "file",
          title: "K56 doc",
        });
        assert.deepEqual(docUpsertV1, [{ id: "k56-doc", version: 1 }]);
        yield* yield* buildDocumentVersionInsert({
          contentHash: sha256("v1 body"),
          documentId: "k56-doc",
          id: "k56-doc:v1",
          version: 1,
        });
        const chunksV1: ChunkUpsertInput[] = [
          {
            anchors: [{ end: 18, start: 0, type: "offset" }],
            chunkId: "k56-c1",
            chunkerVersion: "k56-test-v1",
            contentHash: sha256("alpha introduction"),
            documentId: "k56-doc",
            idx: 0,
            namespace: NAMESPACE,
            text: "alpha introduction",
            versionId: "k56-doc:v1",
          },
          {
            anchors: [{ type: "heading", value: "Setup" }],
            chunkId: "k56-c2",
            chunkerVersion: "k56-test-v1",
            contentHash: sha256("beta heading section"),
            documentId: "k56-doc",
            idx: 1,
            namespace: NAMESPACE,
            text: "beta heading section",
            versionId: "k56-doc:v1",
          },
          {
            anchors: [],
            chunkId: "k56-c3",
            chunkerVersion: "k56-test-v1",
            contentHash: sha256("gamma deep details"),
            documentId: "k56-doc",
            idx: 2,
            namespace: NAMESPACE,
            text: "gamma deep details",
            versionId: "k56-doc:v1",
          },
        ];
        for (const chunk of chunksV1) {
          yield* yield* buildChunkUpsert(chunk);
        }
        const chunkCount = yield* sql.unsafe<Record<string, unknown>>(
          `SELECT count(*)::int AS n FROM chunks
           WHERE namespace = $1 AND valid_to IS NULL`,
          [NAMESPACE]
        );
        assert.equal(integer(chunkCount[0] ?? {}, "n"), 3);

        const anchorRow = yield* sql.unsafe<Record<string, unknown>>(
          "SELECT anchors FROM chunks WHERE chunk_id = $1",
          ["k56-c2"]
        );
        const anchors = decodeAnchors(anchorRow[0]?.["anchors"]);
        if (Result.isFailure(anchors)) {
          assert.fail(anchors.failure.message);
        }
        assert.deepEqual(anchors.success, [
          { type: "heading", value: "Setup" },
        ]);

        // --- Referential + identity invariants ------------------------------
        const orphan = yield* Effect.flip(
          sql.unsafe(
            `INSERT INTO chunks
               (chunk_id, document_id, version_id, namespace, text, content_hash, chunker_version)
             VALUES ('k56-orphan', 'k56-missing-doc', 'k56-doc:v1', $1, 'orphan', $2, 'k56-test-v1')`,
            [NAMESPACE, sha256("orphan")]
          )
        );
        assert.equal(
          sqlStateOf(orphan),
          "23503",
          "a chunk may not reference an unknown document"
        );
        const namespaceOrphan = yield* Effect.flip(
          sql.unsafe(
            `INSERT INTO document (id, namespace, source, external_id, content_hash)
             VALUES ('k56-ns-orphan', 'k56-missing-ns', 'file', 'x', $1)`,
            [sha256("x")]
          )
        );
        assert.equal(
          sqlStateOf(namespaceOrphan),
          "23503",
          "a document may not reference an unregistered namespace"
        );
        const duplicate = yield* Effect.flip(
          sql.unsafe(
            `INSERT INTO document (id, namespace, source, external_id, content_hash)
             VALUES ('k56-dup', $1, 'file', 'docs/k56.md', $2)`,
            [NAMESPACE, sha256("dup")]
          )
        );
        assert.equal(
          sqlStateOf(duplicate),
          "23505",
          "the stable identity key must be unique"
        );
        const wrongVector = yield* Effect.flip(
          sql.unsafe(
            `UPDATE chunks SET embedding = '[1,2,3]'::vector
             WHERE chunk_id = 'k56-c1'`
          )
        );
        assert.match(
          String(isSqlError(wrongVector) ? wrongVector.reason.cause : ""),
          /384/u,
          "the vector(384) typmod must reject foreign dimensions"
        );

        // --- Re-ingesting unchanged content is a full no-op -----------------
        const docBefore = yield* sql.unsafe<Record<string, unknown>>(
          "SELECT version, content_hash, updated_at FROM document WHERE id = $1",
          ["k56-doc"]
        );
        const noop = yield* yield* buildDocumentUpsert({
          contentHash: sha256("v1 body"),
          externalId: "docs/k56.md",
          id: "k56-doc",
          namespace: NAMESPACE,
          source: "file",
          title: "K56 doc",
        });
        assert.equal(noop.length, 0, "unchanged content must return no rows");
        const docAfter = yield* sql.unsafe<Record<string, unknown>>(
          "SELECT version, content_hash, updated_at FROM document WHERE id = $1",
          ["k56-doc"]
        );
        assert.deepEqual(docAfter, docBefore);
        const versionCount = yield* sql.unsafe<Record<string, unknown>>(
          "SELECT count(*)::int AS n FROM document_version WHERE document_id = $1",
          ["k56-doc"]
        );
        assert.equal(integer(versionCount[0] ?? {}, "n"), 1);

        // Embeddings survive without a re-embed (ADR-002 D10).
        yield* sql.unsafe(
          `UPDATE chunks SET embedding = $1::vector, embedding_model = 'k56-test-model'
           WHERE chunk_id = 'k56-c1'`,
          [unitVector384(0)]
        );
        const [unchangedChunk] = chunksV1;
        assert.ok(unchangedChunk, "fixture must define its first chunk");
        yield* yield* buildChunkUpsert(unchangedChunk);
        const preserved = yield* sql.unsafe<Record<string, unknown>>(
          "SELECT embedding::text AS embedding, embedding_model FROM chunks WHERE chunk_id = $1",
          ["k56-c1"]
        );
        assert.equal(text(preserved[0] ?? {}, "embedding"), unitVector384(0));
        assert.equal(
          text(preserved[0] ?? {}, "embedding_model"),
          "k56-test-model"
        );

        // --- Update: version bump, supersession, provenance history ---------
        const updated = yield* yield* buildDocumentUpsert({
          contentHash: sha256("v2 body"),
          externalId: "docs/k56.md",
          id: "k56-doc",
          namespace: NAMESPACE,
          source: "file",
          title: "K56 doc",
        });
        assert.deepEqual(updated, [{ id: "k56-doc", version: 2 }]);
        yield* yield* buildDocumentVersionInsert({
          contentHash: sha256("v2 body"),
          documentId: "k56-doc",
          id: "k56-doc:v2",
          version: 2,
        });
        const superseded = yield* yield* buildChunkSupersede("k56-doc");
        assert.equal(superseded.length, 3);
        const liveAfterSupersede = yield* sql.unsafe<Record<string, unknown>>(
          "SELECT count(*)::int AS n FROM chunks WHERE namespace = $1 AND valid_to IS NULL",
          [NAMESPACE]
        );
        assert.equal(integer(liveAfterSupersede[0] ?? {}, "n"), 0);

        // One reactivated chunk, one new; the dropped chunk stays superseded.
        yield* yield* buildChunkUpsert({
          ...unchangedChunk,
          chunkId: "k56-c1-new",
          versionId: "k56-doc:v2",
        });
        yield* yield* buildChunkUpsert({
          anchors: [],
          chunkId: "k56-c4",
          chunkerVersion: "k56-test-v1",
          contentHash: sha256("delta new material"),
          documentId: "k56-doc",
          idx: 3,
          namespace: NAMESPACE,
          text: "delta new material",
          versionId: "k56-doc:v2",
        });

        const history = yield* sql.unsafe<Record<string, unknown>>(
          `SELECT id, version, content_hash FROM document_version
           WHERE document_id = $1 ORDER BY version`,
          ["k56-doc"]
        );
        assert.deepEqual(
          history.map((row) => [
            integer(row, "version"),
            text(row, "content_hash"),
          ]),
          [
            [1, sha256("v1 body")],
            [2, sha256("v2 body")],
          ],
          "version history must be preserved for provenance"
        );
        const provenance = yield* sql.unsafe<Record<string, unknown>>(
          `SELECT c.chunk_id, c.version_id, v.version
           FROM chunks c JOIN document_version v ON v.id = c.version_id
           WHERE c.document_id = $1 AND c.valid_to IS NULL ORDER BY c.chunk_id`,
          ["k56-doc"]
        );
        assert.deepEqual(
          provenance.map((row) => ({
            chunk_id: text(row, "chunk_id"),
            version: integer(row, "version"),
            version_id: text(row, "version_id"),
          })),
          [
            { chunk_id: "k56-c1", version: 2, version_id: "k56-doc:v2" },
            { chunk_id: "k56-c4", version: 2, version_id: "k56-doc:v2" },
          ]
        );
        const supersededCount = yield* sql.unsafe<Record<string, unknown>>(
          `SELECT count(*)::int AS n FROM chunks
           WHERE document_id = $1 AND valid_to IS NOT NULL`,
          ["k56-doc"]
        );
        assert.equal(integer(supersededCount[0] ?? {}, "n"), 2);
        const reactivated = yield* sql.unsafe<Record<string, unknown>>(
          "SELECT embedding::text AS embedding FROM chunks WHERE chunk_id = $1",
          ["k56-c1"]
        );
        assert.equal(
          text(reactivated[0] ?? {}, "embedding"),
          unitVector384(0),
          "reactivated unchanged chunk must keep its embedding"
        );

        // --- Tombstone hides results; restore brings the current version back
        yield* yield* buildDocumentTombstone("k56-doc");
        yield* yield* buildChunkSupersede("k56-doc");
        const hidden = yield* sql.unsafe<Record<string, unknown>>(
          `SELECT count(*)::int AS n FROM chunks
           WHERE namespace = $1 AND valid_to IS NULL`,
          [NAMESPACE]
        );
        assert.equal(
          integer(hidden[0] ?? {}, "n"),
          0,
          "a tombstoned document must be invisible to live-chunk retrieval"
        );
        yield* yield* buildDocumentRestore("k56-doc");
        yield* yield* buildChunkReactivateCurrent("k56-doc");
        const restored = yield* sql.unsafe<Record<string, unknown>>(
          `SELECT c.chunk_id, v.version FROM chunks c
           JOIN document_version v ON v.id = c.version_id
           WHERE c.document_id = $1 AND c.valid_to IS NULL`,
          ["k56-doc"]
        );
        assert.deepEqual(
          restored.map((row) => text(row, "chunk_id")),
          ["k56-c1", "k56-c4"],
          "restore must bring back exactly the current version's chunks"
        );

        // ADR-002 D8: no result without a citation.
        const citations = yield* sql.unsafe<Record<string, unknown>>(
          `SELECT c.chunk_id, d.source, d.title, d.url
           FROM chunks c JOIN document d ON d.id = c.document_id
           WHERE c.document_id = $1
             AND c.valid_to IS NULL AND d.deleted_at IS NULL
           ORDER BY c.chunk_id`,
          ["k56-doc"]
        );
        assert.deepEqual(
          citations.map((row) => ({
            chunk_id: text(row, "chunk_id"),
            source: text(row, "source"),
            title: text(row, "title"),
            url: row["url"],
          })),
          [
            { chunk_id: "k56-c1", source: "file", title: "K56 doc", url: null },
            { chunk_id: "k56-c4", source: "file", title: "K56 doc", url: null },
          ]
        );

        // --- Hard delete cascades (the GC path) -----------------------------
        yield* sql.unsafe("DELETE FROM document WHERE id = $1", ["k56-doc"]);
        const afterDelete = yield* sql.unsafe<Record<string, unknown>>(
          `SELECT
             (SELECT count(*)::int FROM chunks WHERE document_id = 'k56-doc') AS chunks,
             (SELECT count(*)::int FROM document_version WHERE document_id = 'k56-doc') AS versions`
        );
        assert.deepEqual(
          {
            chunks: integer(afterDelete[0] ?? {}, "chunks"),
            versions: integer(afterDelete[0] ?? {}, "versions"),
          },
          { chunks: 0, versions: 0 }
        );

        yield* sql.unsafe(`DROP SCHEMA ${SCRATCH_SCHEMA} CASCADE`);
      })
    )
);

it.effect.skipIf(!hasLiveDb)(
  "integration: pre-ledger adoption re-tags vectors, clears job text, and backfills matching commits",
  () =>
    withLive(
      Effect.gen(function* run() {
        const sql = yield* SqlClient.SqlClient;
        yield* sql.withTransaction(
          Effect.gen(function* extensions() {
            yield* sql.unsafe(
              "SELECT pg_advisory_xact_lock(hashtext('knowledge_schema_migration'))"
            );
            yield* sql.unsafe(
              "CREATE EXTENSION IF NOT EXISTS vector SCHEMA public"
            );
            yield* sql.unsafe(
              "CREATE EXTENSION IF NOT EXISTS pg_textsearch SCHEMA public"
            );
          })
        );
        yield* sql.unsafe(`DROP SCHEMA IF EXISTS ${SCRATCH_SCHEMA} CASCADE`);
        yield* sql.unsafe(`CREATE SCHEMA ${SCRATCH_SCHEMA}`);
        // The tables as they stood before the ledger, with rows the fake
        // provider wrote under a real model's name.
        const [firstMigration] = KNOWLEDGE_MIGRATIONS;
        assert.ok(firstMigration !== undefined);
        for (const statement of splitMigrationStatements(firstMigration.sql)) {
          yield* sql.unsafe(statement);
        }
        yield* sql.unsafe(
          "INSERT INTO knowledge_namespace (name) VALUES ('retag')"
        );
        yield* sql.unsafe(
          `INSERT INTO document (id, namespace, source, external_id, content_hash)
           VALUES ('d1', 'retag', 'git', 'a.md', $1)`,
          [sha256("a")]
        );
        yield* sql.unsafe(
          `INSERT INTO document_version (id, document_id, version, content_hash)
           VALUES ('d1-v1', 'd1', 1, $1)`,
          [sha256("a")]
        );
        const commit = "a".repeat(40);
        yield* sql.unsafe(
          `INSERT INTO document_version (id, document_id, version, content_hash)
           VALUES ('d1-v2', 'd1', 2, $1)`,
          [sha256("b")]
        );
        yield* sql.unsafe(
          `INSERT INTO ingest_document
             (document_id, namespace, source_id, external_id, version_id, content_hash, commit_ref, provenance)
           VALUES ('ledger-v1', 'retag', 'repo', 'a.md', 'd1-v1', $1, $2, '{}'),
                  ('unrelated-v2', 'other', 'repo', 'a.md', 'd1-v2', $3, $2, '{}')`,
          [sha256("a"), commit, sha256("b")]
        );
        const insertChunk = `INSERT INTO chunks
  (chunk_id, document_id, version_id, namespace, text, content_hash, chunker_version, embedding, embedding_model)
VALUES ($1, 'd1', 'd1-v1', 'retag', $1, $2, 'v1', $3::vector, $4)`;
        yield* sql.unsafe(insertChunk, [
          "c-real-tag",
          sha256("c1"),
          unitVector384(0),
          "BAAI/bge-small-en-v1.5",
        ]);
        yield* sql.unsafe(insertChunk, [
          "c-unembedded",
          sha256("c2"),
          null,
          null,
        ]);
        const insertJob = `INSERT INTO ingest_job
  (id, kind, idempotency_key, source_id, namespace, payload, status)
VALUES ($1, 'document-version', $1, 's', 'retag', $2::jsonb, $3)`;
        const jobPayload = JSON.stringify({
          documentVersion: { content: "private body", documentId: "d1" },
          kind: "document-version",
        });
        yield* sql.unsafe(insertJob, ["job-done", jobPayload, "succeeded"]);
        yield* sql.unsafe(insertJob, ["job-pending", jobPayload, "pending"]);

        assert.deepEqual(
          yield* migrateKnowledgeSchema,
          KNOWLEDGE_MIGRATIONS.map((migration) => migration.id)
        );
        const versions = yield* sql.unsafe<Record<string, unknown>>(
          "SELECT id, commit_sha FROM document_version ORDER BY version"
        );
        assert.deepEqual(
          versions.map((row) => [row["id"], row["commit_sha"]]),
          [
            ["d1-v1", commit],
            ["d1-v2", null],
          ]
        );
        const chunks = yield* sql.unsafe<Record<string, unknown>>(
          "SELECT chunk_id, embedding_model FROM chunks ORDER BY chunk_id"
        );
        assert.deepEqual(
          chunks.map((row) => ({
            chunk_id: text(row, "chunk_id"),
            embedding_model: row["embedding_model"],
          })),
          [
            { chunk_id: "c-real-tag", embedding_model: "fake/384" },
            { chunk_id: "c-unembedded", embedding_model: null },
          ]
        );
        const jobs = yield* sql.unsafe<Record<string, unknown>>(
          "SELECT id, payload -> 'documentVersion' ->> 'content' AS content FROM ingest_job ORDER BY id"
        );
        assert.deepEqual(
          jobs.map((row) => ({
            content: row["content"],
            id: text(row, "id"),
          })),
          [
            { content: null, id: "job-done" },
            { content: "private body", id: "job-pending" },
          ]
        );
        yield* sql.unsafe(`DROP SCHEMA ${SCRATCH_SCHEMA} CASCADE`);
      })
    )
);
