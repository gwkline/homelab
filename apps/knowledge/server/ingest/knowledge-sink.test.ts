import { randomUUID } from "node:crypto";

import { it } from "@effect/vitest";
import { fakePostgres, testConfig } from "@homelab/pg/fake";
import type {
  FakeAnswer,
  FakePostgres,
  FakeQuery,
  FakeResponder,
} from "@homelab/pg/fake";
import { layer } from "@homelab/pg/live";
import { Effect, ManagedRuntime } from "effect";
import { SqlClient } from "effect/sql";
import { assert } from "vitest";

import { resolveEmbeddingWorkerConfig } from "../../src/embed/engine.ts";
import { createFakeEmbeddingProvider } from "../../src/embed/providers.ts";
import { migrateDatabase } from "../../tests/live-fixtures.ts";
import { sqlLayer } from "../postgres.ts";
import { PgKnowledgeSink } from "./knowledge-sink.ts";

const rows = (
  columns: readonly string[],
  values: readonly (readonly string[])[]
): FakeAnswer => ({
  _tag: "rows",
  columns: columns.map((name) => ({ name })),
  command: `SELECT ${values.length}`,
  rows: values,
});

const responder =
  (failOn?: string): FakeResponder =>
  ({ parameters, text }: FakeQuery) => {
    if (failOn !== undefined && text.includes(failOn)) {
      return { _tag: "error", code: "XX000", message: `${failOn} failed` };
    }
    if (text.startsWith("SELECT d.id, d.external_id")) {
      return rows(
        ["id", "external_id"],
        [
          ["doc-a", "docs/a.md"],
          ["doc-b", "docs/b.md"],
        ]
      );
    }
    if (text.includes("ON CONFLICT (namespace, source, external_id)")) {
      return rows(["id", "version"], [[parameters[0] ?? "", "1"]]);
    }
    if (text.startsWith("INSERT INTO document_version")) {
      return rows(["id"], [[parameters[0] ?? ""]]);
    }
    return rows([], []);
  };

/** A sink over a scripted server, keeping one query log per connection. */
const sinkOver = (failOn?: string) =>
  Effect.gen(function* rig() {
    const connections: FakePostgres[] = [];
    const runtime = yield* Effect.acquireRelease(
      Effect.sync(() =>
        ManagedRuntime.make(
          layer(testConfig(), {
            transport: () => {
              const connection = fakePostgres(responder(failOn));
              connections.push(connection);
              return connection.transport();
            },
          })
        )
      ),
      (managed) => managed.disposeEffect
    );
    const config = yield* resolveEmbeddingWorkerConfig({
      provider: yield* createFakeEmbeddingProvider("fake/sink-test"),
    });
    return {
      /** First keyword of every statement, grouped by connection. */
      keywords: () =>
        connections
          .map((connection) =>
            connection.queries().map((query) => query.text.split(/\s/u)[0])
          )
          .filter((statements) => statements.length > 0),
      queries: () => connections.flatMap((connection) => connection.queries()),
      sink: new PgKnowledgeSink(runtime, { config }),
    };
  });

const doc = {
  content: "# Runbook\n\nRestart the primary.",
  documentId: "doc-1",
  externalId: "docs/runbook.md",
  format: "markdown" as const,
  namespace: "homelab-docs",
  source: "git",
  title: "Runbook",
  url: null,
  versionId: "doc-1-v1",
};

it.live(
  "a document version swap runs in one transaction on one connection",
  () =>
    Effect.gen(function* swap() {
      const { keywords, sink } = yield* sinkOver();
      const outcome = yield* Effect.promise(() =>
        sink.processDocumentVersion(doc)
      );
      assert.equal(outcome.status, "ok");
      const [statements, ...others] = keywords();
      assert.deepEqual(others, []);
      assert.equal(statements?.[0], "BEGIN");
      assert.equal(statements?.at(-1), "COMMIT");
      assert.ok((statements?.length ?? 0) > 2);
    })
);

it.live("a tombstone commits, and rolls back on failure", () =>
  Effect.gen(function* tombstone() {
    const ok = yield* sinkOver();
    yield* Effect.promise(() => ok.sink.tombstoneDocument("doc-1"));
    assert.deepEqual(ok.keywords(), [["BEGIN", "UPDATE", "UPDATE", "COMMIT"]]);

    const failing = yield* sinkOver("UPDATE chunks");
    const failure = yield* Effect.flip(
      Effect.tryPromise({
        catch: String,
        try: () => failing.sink.tombstoneDocument("doc-1"),
      })
    );
    assert.equal(failure, "Error: UPDATE chunks failed");
    assert.deepEqual(failing.keywords(), [
      ["BEGIN", "UPDATE", "UPDATE", "ROLLBACK"],
    ]);
  })
);

it.live("concurrent tombstones never interleave on a connection", () =>
  Effect.gen(function* concurrent() {
    const { keywords, sink } = yield* sinkOver();
    yield* Effect.promise(() =>
      Promise.all([
        sink.tombstoneDocument("doc-1"),
        sink.tombstoneDocument("doc-2"),
      ])
    );
    const transaction = ["BEGIN", "UPDATE", "UPDATE", "COMMIT"];
    const connections = keywords();
    assert.equal(connections.flat().length, 2 * transaction.length);
    for (const statements of connections) {
      for (let start = 0; start < statements.length; start += 4) {
        assert.deepEqual(statements.slice(start, start + 4), transaction);
      }
    }
  })
);

it.live("manifest reads and writes are single statements", () =>
  Effect.gen(function* manifests() {
    const { keywords, sink } = yield* sinkOver();
    const manifest = yield* Effect.promise(() => sink.loadManifest("git-abc"));
    assert.deepEqual(manifest, {
      commitSha: null,
      entries: {},
      sourceKey: "git-abc",
    });
    yield* Effect.promise(() =>
      sink.saveManifest({ ...manifest, commitSha: "a".repeat(40) })
    );
    assert.deepEqual(keywords().flat(), ["SELECT", "INSERT"]);
  })
);

it.live("listLiveDocuments queries git live documents for one source", () =>
  Effect.gen(function* liveDocs() {
    const { queries, sink } = yield* sinkOver();
    const liveDocuments = yield* Effect.promise(() =>
      sink.listLiveDocuments("homelab-docs", "source-a")
    );
    assert.deepEqual(liveDocuments, [
      { documentId: "doc-a", externalId: "docs/a.md" },
      { documentId: "doc-b", externalId: "docs/b.md" },
    ]);
    const [query] = queries();
    assert.ok(query);
    assert.deepEqual(query.parameters, ["homelab-docs", "git", "source-a"]);
    assert.match(
      query.text,
      /d\.url IS NOT NULL OR latest\.commit_ref IS NOT NULL/u
    );
    assert.match(query.text, /ORDER BY idoc\.published_at DESC/u);

    const emptyNsError = yield* Effect.flip(
      Effect.tryPromise({
        catch: String,
        try: () => sink.listLiveDocuments("", "source-a"),
      })
    );
    assert.match(emptyNsError, /namespace/u);

    const emptySourceError = yield* Effect.flip(
      Effect.tryPromise({
        catch: String,
        try: () => sink.listLiveDocuments("homelab-docs", ""),
      })
    );
    assert.match(emptySourceError, /source id/u);
  })
);

const databaseUrl = process.env["DATABASE_URL"] ?? "";

it.live.skipIf(databaseUrl === "")(
  "live postgres: the sink publishes, tombstones, and keeps manifests",
  () =>
    Effect.gen(function* live() {
      yield* Effect.promise(() => migrateDatabase(databaseUrl));
      const sql = yield* sqlLayer({
        applicationName: "knowledge-sink-test",
        max: 2,
        statementTimeoutMs: 30_000,
        url: databaseUrl,
      });
      const runtime = yield* Effect.acquireRelease(
        Effect.sync(() => ManagedRuntime.make(sql)),
        (managed) => managed.disposeEffect
      );
      const config = yield* resolveEmbeddingWorkerConfig({
        provider: yield* createFakeEmbeddingProvider("fake/sink-test"),
      });
      const sink = new PgKnowledgeSink(runtime, { config });
      const id = `sink-${randomUUID()}`;
      const document = {
        ...doc,
        documentId: id,
        externalId: `docs/${id}.md`,
        versionId: `${id}-v1`,
      };

      const outcome = yield* Effect.promise(() =>
        sink.processDocumentVersion(document)
      );
      assert.equal(outcome.status, "ok");
      yield* Effect.promise(() => sink.tombstoneDocument(id));

      const manifest = {
        commitSha: "a".repeat(40),
        entries: {},
        sourceKey: id,
      };
      yield* Effect.promise(() => sink.saveManifest(manifest));
      assert.deepEqual(
        yield* Effect.promise(() => sink.loadManifest(id)),
        manifest
      );

      // Verify live document listing isolates source_id, latest publisher, skips tombstones, inline uploads, and non-git docs.
      const ns = `ns-${randomUUID().slice(0, 12)}`;
      const sourceA = `src-a-${id}`;
      const sourceB = `src-b-${id}`;
      const liveA = {
        ...doc,
        documentId: `${id}-a`,
        externalId: "docs/live-a.md",
        namespace: ns,
        source: "git",
        url: "https://github.com/example/a/blob/main/docs/live-a.md",
        versionId: `${id}-a-v1`,
      };
      const tombA = {
        ...doc,
        documentId: `${id}-tomb`,
        externalId: "docs/tomb-a.md",
        namespace: ns,
        source: "git",
        url: "https://github.com/example/a/blob/main/docs/tomb-a.md",
        versionId: `${id}-tomb-v1`,
      };
      const inlineUploadA = {
        ...doc,
        documentId: `${id}-inline`,
        externalId: "docs/inline-upload.md",
        namespace: ns,
        source: "git",
        url: null,
        versionId: `${id}-inline-v1`,
      };
      const sharedPath = {
        ...doc,
        documentId: `${id}-shared`,
        externalId: "docs/shared.md",
        namespace: ns,
        source: "git",
        url: "https://github.com/example/b/blob/main/docs/shared.md",
        versionId: `${id}-shared-v2`,
      };
      const liveB = {
        ...doc,
        documentId: `${id}-b`,
        externalId: "docs/live-b.md",
        namespace: ns,
        source: "git",
        url: "https://github.com/example/b/blob/main/docs/live-b.md",
        versionId: `${id}-b-v1`,
      };
      const nonGit = {
        ...doc,
        documentId: `${id}-url`,
        externalId: "https://example.invalid/page",
        namespace: ns,
        source: "url",
        url: "https://example.invalid/page",
        versionId: `${id}-url-v1`,
      };
      const unledgered = {
        ...doc,
        documentId: `${id}-unledgered`,
        externalId: "docs/unledgered.md",
        namespace: ns,
        source: "git",
        url: "https://github.com/example/a/blob/main/docs/unledgered.md",
        versionId: `${id}-unledgered-v1`,
      };
      for (const entry of [
        liveA,
        tombA,
        inlineUploadA,
        sharedPath,
        liveB,
        nonGit,
        unledgered,
      ]) {
        yield* Effect.promise(() => sink.processDocumentVersion(entry));
      }
      yield* Effect.promise(() => sink.tombstoneDocument(tombA.documentId));

      yield* Effect.promise(() =>
        runtime.runPromise(
          SqlClient.SqlClient.pipe(
            Effect.flatMap((client) =>
              Effect.all([
                client.unsafe(
                  `INSERT INTO ingest_document
  (document_id, namespace, source_id, external_id, version_id, content_hash, provenance)
VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb)`,
                  [
                    `${id}-ledger-a`,
                    ns,
                    sourceA,
                    liveA.externalId,
                    liveA.versionId,
                    "a".repeat(64),
                  ]
                ),
                client.unsafe(
                  `INSERT INTO ingest_document
  (document_id, namespace, source_id, external_id, version_id, content_hash, provenance)
VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb)`,
                  [
                    `${id}-ledger-inline`,
                    ns,
                    sourceA,
                    inlineUploadA.externalId,
                    inlineUploadA.versionId,
                    "a".repeat(64),
                  ]
                ),
                client.unsafe(
                  `INSERT INTO ingest_document
  (document_id, namespace, source_id, external_id, version_id, content_hash, provenance, published_at)
VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb, '2026-01-01T00:00:00Z'::timestamptz)`,
                  [
                    `${id}-ledger-shared-a`,
                    ns,
                    sourceA,
                    sharedPath.externalId,
                    `${id}-shared-v1`,
                    "a".repeat(64),
                  ]
                ),
                client.unsafe(
                  `INSERT INTO ingest_document
  (document_id, namespace, source_id, external_id, version_id, content_hash, provenance, published_at)
VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb, '2026-01-02T00:00:00Z'::timestamptz)`,
                  [
                    `${id}-ledger-shared-b`,
                    ns,
                    sourceB,
                    sharedPath.externalId,
                    sharedPath.versionId,
                    "b".repeat(64),
                  ]
                ),
                client.unsafe(
                  `INSERT INTO ingest_document
  (document_id, namespace, source_id, external_id, version_id, content_hash, provenance)
VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb)`,
                  [
                    `${id}-ledger-tomb`,
                    ns,
                    sourceA,
                    tombA.externalId,
                    tombA.versionId,
                    "a".repeat(64),
                  ]
                ),
                client.unsafe(
                  `INSERT INTO ingest_document
  (document_id, namespace, source_id, external_id, version_id, content_hash, provenance)
VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb)`,
                  [
                    `${id}-ledger-b`,
                    ns,
                    sourceB,
                    liveB.externalId,
                    liveB.versionId,
                    "a".repeat(64),
                  ]
                ),
              ])
            )
          )
        )
      );

      assert.deepEqual(
        yield* Effect.promise(() => sink.listLiveDocuments(ns, sourceA)),
        [
          { documentId: liveA.documentId, externalId: "docs/live-a.md" },
          {
            documentId: unledgered.documentId,
            externalId: "docs/unledgered.md",
          },
        ]
      );
      assert.deepEqual(
        yield* Effect.promise(() => sink.listLiveDocuments(ns, sourceB)),
        [
          { documentId: liveB.documentId, externalId: "docs/live-b.md" },
          { documentId: sharedPath.documentId, externalId: "docs/shared.md" },
          {
            documentId: unledgered.documentId,
            externalId: "docs/unledgered.md",
          },
        ]
      );
    })
);
