import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { it } from "@effect/vitest";
import { fakeLayer, fakePostgres } from "@homelab/pg/fake";
import type { FakeAnswer, FakeColumn } from "@homelab/pg/fake";
import { Effect, Result, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import { isSqlError } from "effect/sql/SqlError";
import type { SqlError } from "effect/sql/SqlError";
import { assert } from "vitest";

import { KnowledgeSchemaError } from "./errors.ts";
import {
  buildChunkReactivateCurrent,
  buildChunkSupersede,
  buildChunkUpsert,
  buildDocumentRestore,
  buildDocumentTombstone,
  buildDocumentUpsert,
  buildDocumentVersionIdLookup,
  buildDocumentVersionInsert,
  buildDocumentVersionInsertGenerated,
  buildNamespaceRegistration,
  ChunkUpsertSchema,
  chunkReactivateCurrentQuery,
  chunkSupersedeQuery,
  chunkUpsertQuery,
  DocumentUpsertSchema,
  documentRestoreQuery,
  documentTombstoneQuery,
  documentUpsertQuery,
  documentVersionIdLookupQuery,
  documentVersionInsertGeneratedQuery,
  documentVersionInsertQuery,
  KNOWLEDGE_MIGRATIONS,
  KNOWLEDGE_NAMESPACE_PATTERN,
  KNOWLEDGE_SCHEMA_VERSION,
  migrateKnowledgeSchema,
  namespaceRegistrationQuery,
  NamespaceRegistrationSchema,
  readKnowledgeSchemaVersion,
  splitMigrationStatements,
} from "./index.ts";

const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

const MIGRATION_SQL = KNOWLEDGE_MIGRATIONS.map(
  (migration) => migration.sql
).join("\n");

const TABLE_DEFINITION =
  /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?<table>\w+)/giu;

const definedTables = (sql: string): string[] =>
  [...sql.matchAll(TABLE_DEFINITION)].map(
    (match) => match.groups?.["table"] ?? ""
  );

const withFakeClient = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient>,
  fake = fakePostgres()
) => Effect.provide(effect, fakeLayer(fake));

const expectInputError = (
  error: KnowledgeSchemaError | SqlError
): KnowledgeSchemaError => {
  if (error instanceof KnowledgeSchemaError) {
    return error;
  }
  assert.fail("expected a KnowledgeSchemaError");
};

const compile = (
  build: Effect.Effect<
    { compile: () => readonly [string, readonly unknown[]] },
    KnowledgeSchemaError,
    SqlClient.SqlClient
  >
) =>
  build.pipe(
    Effect.map((statement) => {
      const [text, params] = statement.compile();
      return { params, text };
    }),
    withFakeClient
  );

const compileId = (
  build: (
    id: string
  ) => Effect.Effect<
    { compile: () => readonly [string, readonly unknown[]] },
    KnowledgeSchemaError,
    SqlClient.SqlClient
  >,
  id: string
) => compile(build(id));

// --- Migration DDL shape -------------------------------------------------

it.effect(
  "migrations define the corpus, the ingest queue, and nothing twice",
  () =>
    Effect.sync(() => {
      assert.deepEqual(definedTables(MIGRATION_SQL).toSorted(), [
        "chunks",
        "document",
        "document_version",
        "git_source_manifest",
        "ingest_document",
        "ingest_job",
        "ingest_source",
        "knowledge_namespace",
      ]);
      const sql = MIGRATION_SQL;
      // Source identity is separate from content versions.
      assert.ok(
        sql.includes("UNIQUE (namespace, source, external_id)"),
        "document identity must be (namespace, source, external_id)"
      );
      assert.ok(
        sql.includes("UNIQUE (document_id, version)"),
        "document_version must be unique per (document, version)"
      );
      // Re-ingesting unchanged text is a DB-level no-op.
      assert.ok(
        sql.includes("UNIQUE (document_id, content_hash)"),
        "chunks must be content-addressed by (document_id, content_hash)"
      );
      for (const fk of [
        "document_id TEXT NOT NULL REFERENCES document(id) ON DELETE CASCADE",
        "version_id TEXT NOT NULL REFERENCES document_version(id) ON DELETE CASCADE",
      ]) {
        assert.ok(sql.includes(fk), `missing FK ${fk}`);
      }
      // Every chunk result must resolve to a source, title, and url (ADR-002 D8).
      for (const column of [
        "source TEXT NOT NULL CHECK (length(source) > 0)",
        "title TEXT",
        "url TEXT",
        "deleted_at TIMESTAMPTZ",
      ]) {
        assert.ok(sql.includes(column), `missing document column ${column}`);
      }
      assert.ok(
        sql.includes("REFERENCES knowledge_namespace(name)"),
        "document and chunks must scope to the namespace registry"
      );
      assert.ok(sql.includes("anchors JSONB NOT NULL DEFAULT '[]'::jsonb"));
      assert.ok(sql.includes("idx INT NOT NULL DEFAULT 0"));
      assert.ok(
        sql.includes("valid_from TIMESTAMPTZ NOT NULL DEFAULT now()") &&
          sql.includes("valid_to TIMESTAMPTZ")
      );
      assert.ok(sql.includes("embedding vector(384)"));
      assert.ok(sql.includes("embedding_model TEXT"));
      // The queue: idempotent enqueue, the live state machine, a version ledger.
      assert.match(sql, /idempotency_key TEXT NOT NULL UNIQUE/u);
      assert.match(
        sql,
        /CHECK \(kind IN \('document', 'document-version', 'source_sync'\)\)/u
      );
      assert.match(
        sql,
        /CHECK \(status IN \('pending', 'running', 'succeeded', 'retryable', 'dead'\)\)/u
      );
      assert.match(
        sql,
        /UNIQUE \(namespace, source_id, external_id, version_id\)/u
      );
    })
);

it.effect("migration DDL carries the advanced and channel indexes", () =>
  Effect.sync(() => {
    const sql = MIGRATION_SQL;
    assert.ok(
      sql.includes(
        "CREATE INDEX IF NOT EXISTS chunks_namespace_active\n  ON chunks (namespace) WHERE valid_to IS NULL"
      ),
      "namespace scoping must be indexed over live chunks"
    );
    assert.ok(
      sql.includes(
        "CREATE INDEX IF NOT EXISTS document_tombstoned\n  ON document (deleted_at) WHERE deleted_at IS NOT NULL"
      ),
      "tombstones must be indexed for the GC clock"
    );
    assert.match(
      sql,
      /CREATE INDEX IF NOT EXISTS ingest_job_claimable[\s\S]*WHERE status IN \('pending', 'retryable'\)/u,
      "the SKIP LOCKED claim scan needs its partial index"
    );
    assert.ok(
      sql.includes("DROP INDEX IF EXISTS ingest_job_claim;"),
      "the claim index for the unused 'queued' status is dropped"
    );
    assert.ok(sql.includes("CREATE EXTENSION IF NOT EXISTS vector"));
    assert.ok(sql.includes("CREATE EXTENSION IF NOT EXISTS pg_textsearch"));
    assert.ok(
      sql.includes(
        "ON chunks USING bm25 (text)\n  WITH (text_config = 'english')\n  WHERE valid_to IS NULL"
      ),
      "bm25 index must be partial over live chunks so corpus statistics exclude them"
    );
    assert.ok(
      sql.includes(
        "ON chunks USING hnsw (embedding vector_cosine_ops)\n  WHERE valid_to IS NULL AND embedding IS NOT NULL"
      ),
      "hnsw index must use the cosine metric over live, embedded chunks"
    );
  })
);

it.effect(
  "migration 1 adopts pre-ledger databases: every statement is re-runnable",
  () =>
    Effect.sync(() => {
      const [first] = KNOWLEDGE_MIGRATIONS;
      assert.ok(first !== undefined);
      for (const column of [
        "idx",
        "content_hash",
        "chunker_version",
        "valid_from",
      ]) {
        assert.ok(
          first.sql.includes(`ADD COLUMN IF NOT EXISTS ${column}`),
          `stopgap upgrade path missing for ${column}`
        );
      }
      for (const statement of first.sql
        .split("\n")
        .filter((line) => /^(?:CREATE|DROP) /u.test(line))) {
        assert.match(
          statement,
          /IF (?:NOT )?EXISTS/u,
          `non-idempotent DDL: ${statement}`
        );
      }
    })
);

it.effect(
  "migration ids are unique and ascending; the schema version is the newest",
  () =>
    Effect.sync(() => {
      const ids = KNOWLEDGE_MIGRATIONS.map((migration) => migration.id);
      assert.deepEqual(
        ids,
        ids.toSorted((a, b) => a - b)
      );
      assert.equal(new Set(ids).size, ids.length);
      assert.equal(KNOWLEDGE_SCHEMA_VERSION, ids.at(-1));
    })
);

it.effect("every table is defined once, in the schema module", () =>
  Effect.sync(() => {
    const definitions = readdirSync(import.meta.dirname, {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile() && /\.m?ts$/u.test(entry.name))
      .flatMap((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return definedTables(readFileSync(file, "utf-8")).map((table) => ({
          file: path.relative(import.meta.dirname, file),
          table,
        }));
      });
    assert.ok(definitions.length > 0);
    assert.deepEqual(
      [...new Set(definitions.map((definition) => definition.file))],
      ["migrations.ts"]
    );
    const tables = definitions.map((definition) => definition.table);
    assert.equal(new Set(tables).size, tables.length, tables.join(", "));
  })
);

// --- Builder SQL ---------------------------------------------------------

it.effect("namespace registration binds an idempotent upsert", () =>
  Effect.gen(function* run() {
    const built = yield* compile(
      buildNamespaceRegistration({
        description: "primary corpus",
        namespace: "homelab-docs",
      })
    );
    assert.deepEqual(built.params, ["homelab-docs", "primary corpus"]);
    assert.ok(built.text.includes("ON CONFLICT (name) DO NOTHING"));
    assert.deepEqual(
      namespaceRegistrationQuery({ namespace: "homelab-docs" }).params,
      ["homelab-docs", null]
    );
    const invalid = Schema.decodeUnknownResult(NamespaceRegistrationSchema)({
      namespace: "bad namespace!",
    });
    assert.isTrue(Result.isFailure(invalid));
    assert.ok(KNOWLEDGE_NAMESPACE_PATTERN.test("a.b-c_d"));
  })
);

it.effect("invalid input is a typed schema failure, never a throw", () =>
  Effect.gen(function* run() {
    const error = yield* Effect.flip(
      buildNamespaceRegistration({
        namespace: "bad namespace!",
      }).pipe(withFakeClient)
    );
    assert.instanceOf(error, KnowledgeSchemaError);
    assert.strictEqual(expectInputError(error).kind, "input");

    const title = Schema.decodeUnknownResult(DocumentUpsertSchema)({
      contentHash: sha256("body"),
      externalId: "docs/k56.md",
      id: "doc-1",
      namespace: "default",
      source: "file",
      title: 5,
    });
    assert.isTrue(Result.isFailure(title));

    const chunk = Schema.decodeUnknownResult(ChunkUpsertSchema)({
      anchors: "[]",
      chunkId: "c-1",
      chunkerVersion: "k56-v1",
      contentHash: sha256("alpha text"),
      documentId: "doc-1",
      idx: 0,
      namespace: "default",
      text: "alpha text",
      versionId: "doc-1:v1",
    });
    assert.isTrue(Result.isFailure(chunk));
  })
);

it.effect("document upsert keys identity and no-ops on unchanged content", () =>
  Effect.gen(function* run() {
    const built = yield* compile(
      buildDocumentUpsert({
        contentHash: sha256("body"),
        externalId: "docs/k56.md",
        id: "doc-1",
        namespace: "default",
        source: "file",
        title: "Doc",
        url: null,
      })
    );
    assert.deepEqual(built.params, [
      "doc-1",
      "default",
      "file",
      "docs/k56.md",
      "Doc",
      null,
      sha256("body"),
    ]);
    assert.ok(
      built.text.includes("ON CONFLICT (namespace, source, external_id)"),
      "identity conflict target must be the stable source key"
    );
    assert.ok(
      built.text.includes("version = document.version + 1"),
      "changed content must bump the version"
    );
    assert.ok(
      built.text.includes(
        "WHERE document.content_hash IS DISTINCT FROM EXCLUDED.content_hash"
      ),
      "unchanged content must filter the update out entirely"
    );
    assert.ok(
      built.text.includes("deleted_at = NULL"),
      "changed content must clear a tombstone"
    );
    assert.ok(built.text.includes("RETURNING id, version"));
    assert.deepEqual(
      documentUpsertQuery({
        contentHash: sha256("body"),
        externalId: "docs/k56.md",
        id: "doc-1",
        namespace: "default",
        source: "file",
        title: "Doc",
        url: null,
      }).params,
      built.params
    );
  })
);

it.effect("document version insert appends history idempotently", () =>
  Effect.gen(function* run() {
    const built = yield* compile(
      buildDocumentVersionInsert({
        contentHash: sha256("v2"),
        documentId: "doc-1",
        id: "doc-1:v2",
        version: 2,
      })
    );
    assert.deepEqual(built.params, [
      "doc-1:v2",
      "doc-1",
      2,
      sha256("v2"),
      null,
    ]);
    assert.ok(
      built.text.includes("ON CONFLICT (document_id, version) DO NOTHING")
    );
    const invalid = yield* Effect.flip(
      buildDocumentVersionInsert({
        contentHash: sha256("v"),
        documentId: "doc-1",
        id: "v0",
        version: 0,
      }).pipe(withFakeClient)
    );
    assert.strictEqual(expectInputError(invalid).kind, "input");
    assert.deepEqual(
      documentVersionInsertQuery({
        contentHash: sha256("v2"),
        documentId: "doc-1",
        id: "doc-1:v2",
        version: 2,
      }).params,
      built.params
    );
  })
);

it.effect(
  "generated-id version insert records a claimed id without an id param",
  () =>
    Effect.gen(function* run() {
      const built = yield* compile(
        buildDocumentVersionInsertGenerated({
          commit: "b".repeat(40),
          contentHash: sha256("v2"),
          documentId: "doc-1",
          version: 2,
        })
      );
      assert.deepEqual(built.params, [
        "doc-1",
        2,
        sha256("v2"),
        "b".repeat(40),
      ]);
      assert.ok(built.text.includes("RETURNING id"));
      assert.ok(
        built.text.includes("ON CONFLICT (document_id, version) DO NOTHING")
      );
      assert.deepEqual(
        documentVersionInsertGeneratedQuery({
          commit: "b".repeat(40),
          contentHash: sha256("v2"),
          documentId: "doc-1",
          version: 2,
        }).params,
        built.params
      );
    })
);

it.effect("version id lookup resolves a deterministic id to its row", () =>
  Effect.gen(function* run() {
    const built = yield* compileId(buildDocumentVersionIdLookup, "doc-1:v2");
    assert.deepEqual(built.params, ["doc-1:v2"]);
    assert.ok(
      built.text.includes(
        "SELECT id, document_id, version FROM document_version"
      )
    );
    assert.ok(built.text.includes("WHERE id = $1"));
    const invalid = yield* Effect.flip(
      buildDocumentVersionIdLookup("").pipe(withFakeClient)
    );
    assert.strictEqual(expectInputError(invalid).kind, "input");
    assert.deepEqual(documentVersionIdLookupQuery("doc-1:v2").params, [
      "doc-1:v2",
    ]);
  })
);

it.effect(
  "chunk supersede hides live chunks via the channels' own predicate",
  () =>
    Effect.gen(function* run() {
      const built = yield* compileId(buildChunkSupersede, "doc-1");
      assert.deepEqual(built.params, ["doc-1"]);
      assert.ok(built.text.includes("SET valid_to = now()"));
      assert.ok(
        built.text.includes("WHERE document_id = $1 AND valid_to IS NULL")
      );
      assert.deepEqual(chunkSupersedeQuery("doc-1").params, ["doc-1"]);
    })
);

it.effect(
  "chunk upsert is content-addressed and never rewrites embeddings",
  () =>
    Effect.gen(function* run() {
      const chunk = {
        anchors: [{ end: 9, start: 0, type: "offset" }],
        chunkId: "c-1",
        chunkerVersion: "k56-v1",
        contentHash: sha256("alpha text"),
        documentId: "doc-1",
        idx: 0,
        namespace: "default",
        text: "alpha text",
        versionId: "doc-1:v1",
      };
      const built = yield* compile(buildChunkUpsert(chunk));
      assert.deepEqual(built.params, [
        "c-1",
        "doc-1",
        "doc-1:v1",
        "default",
        0,
        "alpha text",
        sha256("alpha text"),
        JSON.stringify([{ end: 9, start: 0, type: "offset" }]),
        "k56-v1",
      ]);
      assert.ok(
        built.text.includes("ON CONFLICT (document_id, content_hash)"),
        "chunk identity is content-addressed"
      );
      assert.ok(
        built.text.includes("valid_to = NULL") &&
          built.text.includes("valid_from = now()"),
        "conflicting rows must be reactivated"
      );
      assert.ok(
        !built.text.includes("embedding ="),
        "the reactivation must not touch the embedding column"
      );
      assert.ok(built.text.includes("RETURNING chunk_id"));
      assert.deepEqual(chunkUpsertQuery(chunk).params, built.params);
      const invalid = yield* Effect.flip(
        buildChunkUpsert({ ...chunk, idx: -1 }).pipe(withFakeClient)
      );
      assert.strictEqual(expectInputError(invalid).kind, "input");
    })
);

it.effect("tombstone sets the delete marker without destroying history", () =>
  Effect.gen(function* run() {
    const tombstone = yield* compileId(buildDocumentTombstone, "doc-1");
    assert.deepEqual(tombstone.params, ["doc-1"]);
    assert.ok(
      tombstone.text.includes("deleted_at = COALESCE(deleted_at, now())"),
      "re-tombstoning must not move the clock"
    );
    assert.ok(tombstone.text.includes("RETURNING id, deleted_at"));
    assert.deepEqual(documentTombstoneQuery("doc-1").params, ["doc-1"]);

    const restore = yield* compileId(buildDocumentRestore, "doc-1");
    assert.ok(restore.text.includes("SET deleted_at = NULL"));
    assert.deepEqual(documentRestoreQuery("doc-1").params, ["doc-1"]);

    const reactivate = yield* compileId(buildChunkReactivateCurrent, "doc-1");
    assert.ok(
      reactivate.text.includes("v.version = d.version"),
      "reactivation must target the document's current version only"
    );
    assert.ok(reactivate.text.includes("c.valid_to IS NOT NULL"));
    assert.deepEqual(chunkReactivateCurrentQuery("doc-1").params, ["doc-1"]);
  })
);

// --- Migration execution -------------------------------------------------

interface LedgerOptions {
  readonly applied: readonly number[];
  readonly failOn?: string;
  readonly present?: boolean;
  readonly version?: number;
}

// The fake server sends binary results, so an int4 cell is its four
// big-endian bytes and a boolean is one byte.
const int4 = (value: number): string => String.fromCodePoint(0, 0, 0, value);
const bool = (value: boolean): string => String.fromCodePoint(value ? 1 : 0);
const int4Column = (name: string): FakeColumn => ({ name, typeOid: 23 });
const boolColumn = (name: string): FakeColumn => ({ name, typeOid: 16 });

const ledgerResponder =
  (
    options: LedgerOptions
  ): ((query: { readonly text: string }) => FakeAnswer) =>
  (query) => {
    if (options.failOn !== undefined && query.text.includes(options.failOn)) {
      return { _tag: "error", code: "XX000", message: "migration failed" };
    }
    if (query.text === "SELECT id FROM knowledge_schema_migration") {
      return {
        _tag: "rows",
        columns: [int4Column("id")],
        rows: options.applied.map((id) => [int4(id)]),
      };
    }
    if (query.text.includes("to_regclass")) {
      return {
        _tag: "rows",
        columns: [boolColumn("present")],
        rows: [[bool(options.present ?? false)]],
      };
    }
    if (query.text.includes("COALESCE(max(id), 0)")) {
      return {
        _tag: "rows",
        columns: [int4Column("version")],
        rows: [[int4(options.version ?? 0)]],
      };
    }
    return { _tag: "rows", columns: [], rows: [] };
  };

it.effect(
  "migrate applies pending migrations under an advisory lock in one transaction",
  () =>
    Effect.gen(function* run() {
      const fake = fakePostgres(ledgerResponder({ applied: [] }));
      const applied = yield* migrateKnowledgeSchema.pipe(
        Effect.provide(fakeLayer(fake))
      );
      assert.deepEqual(
        applied,
        KNOWLEDGE_MIGRATIONS.map((migration) => migration.id)
      );
      const texts = fake.queries().map((query) => query.text);
      assert.equal(texts[0], "BEGIN");
      // Index builds and lock waits must not hit the pool's statement timeout.
      assert.equal(texts[1], "SET LOCAL statement_timeout = 0");
      assert.match(texts[2] ?? "", /pg_advisory_xact_lock/u);
      assert.match(texts[3] ?? "", /knowledge_schema_migration/u);
      assert.equal(texts[4], "SELECT id FROM knowledge_schema_migration");
      const [firstMigration] = KNOWLEDGE_MIGRATIONS;
      assert.ok(firstMigration !== undefined);
      const migrationStatements = splitMigrationStatements(firstMigration.sql);
      assert.deepEqual(
        texts.slice(5, 5 + migrationStatements.length),
        migrationStatements
      );
      const inserted = texts.findIndex((text) =>
        text.startsWith("INSERT INTO knowledge_schema_migration")
      );
      assert.equal(inserted, 5 + migrationStatements.length);
      assert.equal(texts.at(-1), "COMMIT");
    })
);

it.effect("migrate is a no-op once every migration is recorded", () =>
  Effect.gen(function* run() {
    const fake = fakePostgres(
      ledgerResponder({
        applied: KNOWLEDGE_MIGRATIONS.map((migration) => migration.id),
      })
    );
    const applied = yield* migrateKnowledgeSchema.pipe(
      Effect.provide(fakeLayer(fake))
    );
    assert.deepEqual(applied, []);
    const migrationStatements = new Set(
      KNOWLEDGE_MIGRATIONS.flatMap((migration) =>
        splitMigrationStatements(migration.sql)
      )
    );
    assert.ok(
      !fake.queries().some((query) => migrationStatements.has(query.text)),
      "applied migrations never re-run"
    );
  })
);

it.effect("startup on a migrated schema runs no ingest job index DDL", () =>
  Effect.gen(function* run() {
    const fake = fakePostgres(
      ledgerResponder({
        applied: KNOWLEDGE_MIGRATIONS.map((migration) => migration.id),
      })
    );
    const applied = yield* migrateKnowledgeSchema.pipe(
      Effect.provide(fakeLayer(fake))
    );
    assert.deepEqual(applied, []);
    assert.notMatch(
      fake
        .queries()
        .map((query) => query.text)
        .join("\n"),
      /CREATE INDEX[^;]*\bON ingest_job\b/iu
    );
  })
);

it.effect("a failing migration rolls back with its ledger row", () =>
  Effect.gen(function* run() {
    const fake = fakePostgres(
      ledgerResponder({
        applied: [],
        failOn: "CREATE EXTENSION IF NOT EXISTS vector",
      })
    );
    const error = yield* Effect.flip(
      migrateKnowledgeSchema.pipe(Effect.provide(fakeLayer(fake)))
    );
    assert.isTrue(isSqlError(error));
    const texts = fake.queries().map((query) => query.text);
    assert.equal(texts.at(-1), "ROLLBACK");
    assert.ok(!texts.includes("COMMIT"));
  })
);

it.effect(
  "the schema version reads 0 before the ledger exists, then its newest id",
  () =>
    Effect.gen(function* run() {
      const absentFake = fakePostgres(ledgerResponder({ applied: [] }));
      const before = yield* readKnowledgeSchemaVersion.pipe(
        Effect.provide(fakeLayer(absentFake))
      );
      assert.equal(before, 0);
      assert.equal(
        absentFake.queries().length,
        1,
        "no query touches a missing ledger"
      );

      const presentFake = fakePostgres(
        ledgerResponder({
          applied: KNOWLEDGE_MIGRATIONS.map((migration) => migration.id),
          present: true,
          version: KNOWLEDGE_SCHEMA_VERSION,
        })
      );
      const after = yield* readKnowledgeSchemaVersion.pipe(
        Effect.provide(fakeLayer(presentFake))
      );
      assert.equal(after, KNOWLEDGE_SCHEMA_VERSION);
    })
);
