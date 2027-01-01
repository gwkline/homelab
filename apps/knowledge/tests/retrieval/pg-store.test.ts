import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import type { SqlQuery } from "../../server/postgres.ts";
import { PgRetrievalStore } from "../../server/retrieval/pg-store.ts";
import { StoreUnavailableError } from "../../server/retrieval/store.ts";
import type { SearchOptions } from "../../server/retrieval/store.ts";
import {
  createFakeEmbeddingProvider,
  embeddingProviderError,
} from "../../src/embed/providers.ts";
import { KNOWLEDGE_SCHEMA_VERSION } from "../../src/schema/index.ts";

/**
 * Answers canned rows per statement shape (BM25 scan, vector
 * scan, citation join), recording those in `queries`. Schema-ledger reads
 * report `schemaVersion` (default: current) and land in `schemaQueries`.
 */
const fakeQuery = (rows: {
  bm25?: Record<string, unknown>[];
  metadata?: Record<string, unknown>[];
  models?: Record<string, unknown>[];
  schemaVersion?: number;
  vector?: Record<string, unknown>[];
}) => {
  const queries: { params: unknown[]; text: string }[] = [];
  const schemaQueries: string[] = [];
  const query: SqlQuery = (text, params = []) =>
    Effect.sync(() => {
      if (text.includes("knowledge_schema_migration")) {
        schemaQueries.push(text);
        const version = rows.schemaVersion ?? KNOWLEDGE_SCHEMA_VERSION;
        return text.includes("to_regclass")
          ? [{ present: version > 0 }]
          : [{ version }];
      }
      queries.push({ params: [...params], text });
      if (text.includes("to_bm25query")) {
        return rows.bm25 ?? [];
      }
      if (text.includes("<=>")) {
        return rows.vector ?? [];
      }
      if (text.includes("JOIN document")) {
        return rows.metadata ?? [];
      }
      if (text.includes('GROUP BY "embedding_model"')) {
        return rows.models ?? [];
      }
      return [];
    });
  return { queries, query, schemaQueries };
};

const fakeEmbeddings = await Effect.runPromise(
  createFakeEmbeddingProvider("fake/deterministic-v1", 384)
);

/** Build a store and record the SQL it runs. */
const rig = (rows: Parameters<typeof fakeQuery>[0]) => {
  const fake = fakeQuery(rows);
  return {
    queries: fake.queries,
    schemaQueries: fake.schemaQueries,
    store: new PgRetrievalStore(fake.query, {
      provider: fakeEmbeddings,
    }),
  };
};

const metadataRow = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  anchors: JSON.stringify([{ end: 40, start: 0, type: "offset" }]),
  chunk_id: "chunk-1",
  commit_sha: null,
  created_at: new Date("2026-10-01T00:00:00Z"),
  document_id: "doc-1",
  external_id: "docs/runbook.md",
  namespace: "default",
  registered_source_id: "homelab-docs",
  source: "git",
  text: "Restart the postgres primary.",
  title: "runbook.md",
  url: "https://github.com/gwkline/homelab/blob/abc/docs/runbook.md",
  valid_to: null,
  version_row_id: "ver-1",
  ...overrides,
});

const searchOptions = (
  overrides: Partial<SearchOptions> = {}
): SearchOptions => ({
  filters: {
    includeSuperseded: false,
    pathPrefixes: [],
    sourceIds: [],
    tags: [],
  },
  limitPerChannel: 10,
  namespace: "default",
  query: "restart postgres",
  queryEmbedding: null,
  ...overrides,
});

it("bm25-only search: channel query + citation join, mapped candidates", async () => {
  const pool = rig({
    bm25: [
      {
        anchors: [],
        chunk_id: "chunk-1",
        document_id: "doc-1",
        namespace: "default",
        score: -3.5,
        text: "Restart the postgres primary.",
        version_id: "ver-1",
      },
    ],
    metadata: [metadataRow()],
  });
  const result = await pool.store.search(searchOptions());
  assert.equal(result.bm25.length, 1);
  const candidate = result.bm25[0] as NonNullable<(typeof result.bm25)[0]>;
  assert.equal(candidate.chunk.chunkId, "chunk-1");
  assert.equal(candidate.bm25Score, 3.5, "negative BM25 inverted to positive");
  assert.equal(candidate.chunk.title, "docs/runbook.md");
  assert.equal(candidate.chunk.source.kind, "git", "git label maps onto git");
  assert.equal(candidate.chunk.source.sourceId, "homelab-docs");
  assert.equal(candidate.chunk.source.path, "docs/runbook.md");
  assert.equal(candidate.chunk.version.commit, null);
  assert.equal(candidate.chunk.version.versionId, "ver-1");
  assert.equal(candidate.chunk.version.status, "current");
  assert.equal(candidate.chunk.provenance.ingestionEventId, "ver-1");
  assert.equal(candidate.vectorScore, null);
  assert.equal(result.vector.length, 0, "no embedding → no vector channel");
  const bm25Text = pool.queries[0]?.text;
  assert.match(bm25Text ?? "", /to_bm25query/u);
  assert.match(bm25Text ?? "", /AND "valid_to" IS NULL/u);
});

it("cites a superseded GitHub chunk at its own commit", async () => {
  const commit = "a".repeat(40);
  const pool = rig({
    metadata: [
      metadataRow({
        commit_sha: commit,
        url: `https://github.com/gwkline/homelab/blob/${"b".repeat(40)}/docs/runbook.md`,
        valid_to: new Date("2026-10-02T00:00:00Z"),
      }),
    ],
    vector: [
      {
        anchors: "[]",
        chunk_id: "chunk-1",
        distance: 0.25,
        document_id: "doc-1",
        namespace: "default",
        text: "Restart the postgres primary.",
        version_id: "ver-1",
      },
    ],
  });
  const result = await pool.store.search(
    searchOptions({
      filters: {
        includeSuperseded: true,
        pathPrefixes: [],
        sourceIds: ["gwkline/homelab"],
        tags: [],
      },
      queryEmbedding: Array.from({ length: 384 }, () => 0.1),
    })
  );
  const hit = result.vector[0]?.chunk;
  assert.equal(hit?.version.commit, commit);
  assert.deepEqual(hit.source, {
    kind: "github",
    path: "docs/runbook.md",
    sourceId: "gwkline/homelab",
    url: `https://github.com/gwkline/homelab/blob/${commit}/docs/runbook.md`,
  });
});

it("vector search runs when a query embedding is present", async () => {
  const pool = rig({
    metadata: [metadataRow()],
    vector: [
      {
        anchors: "[]",
        chunk_id: "chunk-1",
        distance: 0.25,
        document_id: "doc-1",
        namespace: "default",
        text: "Restart the postgres primary.",
        version_id: "ver-1",
      },
    ],
  });
  const embedding = Array.from({ length: 384 }, (_, i) => (i % 7) / 10 + 0.01);
  const result = await pool.store.search(
    searchOptions({ queryEmbedding: embedding })
  );
  assert.equal(result.vector.length, 1);
  const candidate = result.vector[0] as NonNullable<(typeof result.vector)[0]>;
  assert.ok(candidate.vectorScore !== null);
  assert.ok(
    Math.abs((candidate.vectorScore ?? 0) - 0.75) < 1e-9,
    "1 - distance"
  );

  const vectorQuery = pool.queries.find((q) => q.text.includes("<=>"));
  assert.ok(vectorQuery, "the pgvector query ran");
  assert.match(vectorQuery?.text ?? "", /"embedding_model" = \$3/u);
});

it("tombstoned documents drop out of both channels' candidates", async () => {
  const pool = rig({
    bm25: [
      {
        anchors: [],
        chunk_id: "chunk-1",
        document_id: "doc-1",
        namespace: "default",
        score: -3.5,
        text: "text",
        version_id: "ver-1",
      },
    ],
    metadata: [],
  });
  const result = await pool.store.search(searchOptions());
  assert.equal(
    result.bm25.length,
    0,
    "the citation join returned no live document row"
  );
  const join = pool.queries.find((q) => q.text.includes("deleted_at IS NULL"));
  assert.ok(join, "the D8 live-join predicate is in the SQL");
});

it("sourceId filters and superseded status map through the join", async () => {
  const pool = rig({
    bm25: [
      {
        anchors: [],
        chunk_id: "chunk-2",
        document_id: "doc-1",
        namespace: "default",
        score: -2,
        text: "text",
        version_id: "ver-1",
      },
    ],
    metadata: [
      metadataRow({ chunk_id: "chunk-2", valid_to: "2026-10-02T00:00:00Z" }),
    ],
  });
  const result = await pool.store.search(
    searchOptions({
      filters: {
        includeSuperseded: true,
        pathPrefixes: [],
        sourceIds: ["doc-1"],
        tags: [],
      },
    })
  );
  assert.equal(result.bm25.length, 1);
  const candidate = result.bm25[0] as NonNullable<(typeof result.bm25)[0]>;
  assert.equal(candidate.chunk.version.status, "superseded");
  const bm25Text = pool.queries[0]?.text;
  assert.match(
    bm25Text ?? "",
    /AND "valid_to" IS NULL/u,
    "BM25 cannot score superseded chunks, so it stays on live ones"
  );
  const join = pool.queries.find((q) => q.text.includes("JOIN document"));
  assert.deepEqual(join?.params?.[1], ["doc-1"], "sourceIds reach the join");
});

it("tag filters return an honest empty (no tag column in #56)", async () => {
  const pool = rig({});
  const result = await pool.store.search(
    searchOptions({
      filters: {
        includeSuperseded: false,
        pathPrefixes: [],
        sourceIds: [],
        tags: ["ops"],
      },
    })
  );
  assert.deepEqual(result, { bm25: [], vector: [] });
  assert.equal(pool.queries.length, 0, "no SQL ran at all");
});

it("a GitHub URL supplies the commit and repository when commit_sha is missing", async () => {
  const commit = "c".repeat(40);
  const pool = rig({
    bm25: [
      {
        anchors: [],
        chunk_id: "chunk-1",
        document_id: "doc-1",
        namespace: "default",
        score: -1,
        text: "# Restart\n\nRestart the postgres primary.",
        version_id: "ver-1",
      },
    ],
    metadata: [
      metadataRow({
        commit_sha: null,
        text: "# Restart\n\nRestart the postgres primary.",
        url: `https://github.com/gwkline/homelab/blob/${commit}/docs/runbook.md`,
      }),
    ],
  });
  const result = await pool.store.search(searchOptions());
  const hit = result.bm25[0]?.chunk;
  assert.equal(hit?.title, "Restart");
  assert.equal(hit?.version.commit, commit);
  assert.deepEqual(hit?.source, {
    kind: "github",
    path: "docs/runbook.md",
    sourceId: "gwkline/homelab",
    url: `https://github.com/gwkline/homelab/blob/${commit}/docs/runbook.md`,
  });
});

it("title falls back to the external id when the document has none", async () => {
  const pool = rig({
    bm25: [
      {
        anchors: [],
        chunk_id: "chunk-1",
        document_id: "doc-1",
        namespace: "default",
        score: -1,
        text: "text",
        version_id: "ver-1",
      },
    ],
    metadata: [metadataRow({ title: null })],
  });
  const result = await pool.store.search(searchOptions());
  const candidate = result.bm25[0] as NonNullable<(typeof result.bm25)[0]>;
  assert.equal(candidate.chunk.title, "docs/runbook.md");
});

const unavailableQuery = () => Effect.fail(new Error("connection refused"));

it("database failures surface as StoreUnavailableError", async () => {
  await assert.rejects(
    new PgRetrievalStore(unavailableQuery, {
      provider: fakeEmbeddings,
    }).search(searchOptions()),
    /retrieval store unavailable/u
  );
});

it("embedQuery returns a validated vector or null on failure", async () => {
  const { store: s } = rig({});
  const vector = await s.embedQuery("restart the primary");
  assert.ok(Array.isArray(vector));
  assert.equal(vector?.length, 384);
  const broken = new PgRetrievalStore({} as never, {
    provider: {
      dimensions: 384,
      embed: () =>
        Effect.fail(embeddingProviderError("network", "provider down")),
      model: "broken",
      name: "fake",
    },
  });
  assert.equal(await broken.embedQuery("restart"), null);
});

it("search is unavailable until ingest has migrated, and retrieval issues no DDL", async () => {
  const rows: Parameters<typeof fakeQuery>[0] = { schemaVersion: 0 };
  const pool = rig(rows);
  await assert.rejects(
    pool.store.search(searchOptions()),
    (error: unknown) =>
      error instanceof StoreUnavailableError &&
      /schema is at version 0/u.test(error.message)
  );
  await assert.rejects(pool.store.ping(), /schema is at version 0/u);
  assert.deepEqual(
    pool.queries.map((q) => q.text),
    ["SELECT 1"]
  );

  rows.schemaVersion = KNOWLEDGE_SCHEMA_VERSION;
  await pool.store.search(searchOptions());
  await pool.store.search(searchOptions());
  await pool.store.ping();
  const statements = [
    ...pool.schemaQueries,
    ...pool.queries.map((q) => q.text),
  ];
  assert.ok(
    statements.every((text) => !/\b(?:CREATE|ALTER|DROP)\b/iu.test(text)),
    "retrieval never issues DDL"
  );
  const checksAfterReady = pool.schemaQueries.length;
  await pool.store.search(searchOptions());
  assert.equal(
    pool.schemaQueries.length,
    checksAfterReady,
    "a current schema is not re-read"
  );
});

it("only a real embedding provider enables the vector channel", () => {
  const { store: fake } = rig({});
  assert.equal(fake.vectorSearch, false);
  const real = new PgRetrievalStore({} as never, {
    provider: {
      dimensions: 384,
      embed: () => Effect.succeed([]),
      model: "BAAI/bge-small-en-v1.5",
      name: "openai-compatible",
    },
  });
  assert.equal(real.vectorSearch, true);
});

it("the embedding report counts live embedded chunks per stored model", async () => {
  const pool = rig({
    models: [
      { chunks: "12", model: "BAAI/bge-small-en-v1.5" },
      { chunks: 4, model: "fake/384" },
    ],
  });
  assert.deepEqual(await pool.store.embeddingReport(), {
    configuredModel: "fake/deterministic-v1",
    storedModels: [
      { chunks: 12, model: "BAAI/bge-small-en-v1.5" },
      { chunks: 4, model: "fake/384" },
    ],
  });
  const query = pool.queries.at(-1)?.text ?? "";
  assert.match(query, /"embedding" IS NOT NULL AND "valid_to" IS NULL/u);

  const behind = rig({ schemaVersion: 0 });
  await assert.rejects(behind.store.embeddingReport(), StoreUnavailableError);
});
