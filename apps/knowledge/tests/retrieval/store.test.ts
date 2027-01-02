import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Schema } from "effect";

import {
  MemoryStore,
  MemoryStoreOptionsSchema,
  hashEmbed,
  memoryStoreFromSeedFile,
} from "../../server/retrieval/memory-store.ts";
import type {
  MemoryDocumentInput,
  MemoryVersionInput,
} from "../../server/retrieval/memory-store.ts";
import {
  RetrievalStoreError,
  SearchOptionsSchema,
} from "../../server/retrieval/store.ts";
import type { SearchOptions } from "../../server/retrieval/store.ts";

// Characterisation of the in-memory retrieval store: these assertions were
// written against the pre-rebuild store and pin the behaviour the rebuilt
// one must keep. The Postgres store has its own ported suite next door.

const offset = (start: number, end: number) => ({
  end,
  start,
  type: "offset" as const,
});

const version = (
  overrides: Partial<MemoryVersionInput> = {}
): MemoryVersionInput => ({
  chunks: [],
  provenance: {
    ingestedAt: "2026-10-01T00:00:00Z",
    ingestionEventId: "evt-1",
  },
  version: {
    commit: "abc123",
    createdAt: "2026-10-01T00:00:00Z",
    status: "current",
    versionId: "v1",
  },
  ...overrides,
});

const document = (
  overrides: Partial<MemoryDocumentInput> = {}
): MemoryDocumentInput => ({
  documentId: "doc-a",
  namespace: "default",
  source: {
    kind: "github",
    path: "docs/runbook.md",
    sourceId: "src-a",
    url: "https://github.com/gwkline/homelab/blob/abc/docs/runbook.md",
  },
  title: "Runbook",
  versions: [version()],
  ...overrides,
});

const corpus = (): MemoryDocumentInput[] => [
  document({
    versions: [
      version({
        chunks: [
          {
            anchors: [offset(0, 40)],
            chunkId: "chunk-a1",
            tags: ["ops"],
            text: "Restart the postgres primary to fail over.",
          },
          {
            anchors: [offset(41, 80)],
            chunkId: "chunk-a2",
            tags: ["net"],
            text: "Unrelated network dns notes.",
          },
        ],
      }),
    ],
  }),
  document({
    documentId: "doc-b",
    source: { kind: "file", path: null, sourceId: "src-b", url: null },
    title: "Backup notes",
    versions: [
      version({
        chunks: [
          {
            anchors: [offset(0, 30)],
            chunkId: "chunk-b1",
            tags: ["ops"],
            text: "Postgres backup runs nightly with restic.",
          },
        ],
        version: {
          commit: null,
          createdAt: "2026-09-01T00:00:00Z",
          status: "superseded",
          versionId: "v0",
        },
      }),
    ],
  }),
  document({
    documentId: "doc-c",
    namespace: "other",
    versions: [
      version({
        chunks: [
          {
            anchors: [offset(0, 20)],
            chunkId: "chunk-c1",
            tags: [],
            text: "Postgres in another namespace.",
          },
        ],
      }),
    ],
  }),
  document({
    documentId: "doc-d",
    versions: [
      version({
        chunks: [
          {
            anchors: [offset(0, 20)],
            chunkId: "chunk-d1",
            tags: [],
            text: "Postgres tombstoned away.",
          },
        ],
        version: {
          commit: null,
          createdAt: "2026-09-02T00:00:00Z",
          status: "deleted",
          versionId: "v-del",
        },
      }),
    ],
  }),
  document({
    documentId: "doc-e",
    title: "Vector champion",
    versions: [
      version({
        chunks: [
          {
            anchors: [offset(0, 10)],
            chunkId: "chunk-e",
            embedding: [1, 0],
            tags: [],
            text: "vector champion",
          },
          {
            anchors: [offset(11, 20)],
            chunkId: "chunk-f",
            embedding: [0.2, 0.98],
            tags: [],
            text: "vector runner up",
          },
          {
            anchors: [offset(21, 30)],
            chunkId: "chunk-g",
            tags: [],
            text: "vector absent",
          },
        ],
      }),
    ],
  }),
];

const options = (overrides: Partial<SearchOptions> = {}): SearchOptions => ({
  filters: {
    includeSuperseded: false,
    pathPrefixes: [],
    sourceIds: [],
    tags: [],
  },
  limitPerChannel: 10,
  namespace: "default",
  query: "",
  queryEmbedding: null,
  ...overrides,
});

const ids = (candidates: readonly { chunk: { chunkId: string } }[]): string[] =>
  candidates.map((candidate) => candidate.chunk.chunkId);

it("bm25 ranks only live, in-namespace chunks with a positive score", async () => {
  const store = new MemoryStore({ documents: corpus() });
  const result = await store.search(options({ query: "postgres" }));

  assert.deepEqual(ids(result.bm25), ["chunk-a1"]);
  assert.equal(
    store.size,
    8,
    "every version's chunks are held, but visibility filters them"
  );
  assert.deepEqual(ids(result.vector), [], "no embedding means no vector");
});

it("includeSuperseded re-admits superseded chunks, never deleted ones", async () => {
  const store = new MemoryStore({ documents: corpus() });
  const result = await store.search(
    options({
      filters: {
        includeSuperseded: true,
        pathPrefixes: [],
        sourceIds: [],
        tags: [],
      },
      query: "postgres",
    })
  );

  assert.deepEqual(ids(result.bm25).toSorted(), ["chunk-a1", "chunk-b1"]);
  assert.ok(
    !ids(result.bm25).includes("chunk-d1"),
    "a deleted version never reaches a channel"
  );
});

it("tag and source filters are conjunctive", async () => {
  const store = new MemoryStore({ documents: corpus() });

  const tagged = await store.search(
    options({
      filters: {
        includeSuperseded: false,
        pathPrefixes: [],
        sourceIds: [],
        tags: ["ops"],
      },
      query: "postgres",
    })
  );
  assert.deepEqual(ids(tagged.bm25), ["chunk-a1"]);

  const both = await store.search(
    options({
      filters: {
        includeSuperseded: false,
        pathPrefixes: [],
        sourceIds: [],
        tags: ["ops", "net"],
      },
      query: "postgres",
    })
  );
  assert.deepEqual(ids(both.bm25), [], "no chunk carries both tags");

  const sourced = await store.search(
    options({
      filters: {
        includeSuperseded: true,
        pathPrefixes: [],
        sourceIds: ["src-b"],
        tags: [],
      },
      query: "postgres",
    })
  );
  assert.deepEqual(ids(sourced.bm25), ["chunk-b1"]);
});

it("pathPrefixes keep only matching document paths", async () => {
  const store = new MemoryStore({ documents: corpus() });
  const result = await store.search(
    options({
      filters: {
        includeSuperseded: false,
        pathPrefixes: ["docs"],
        sourceIds: [],
        tags: [],
      },
      query: "postgres",
    })
  );
  assert.deepEqual(ids(result.bm25), ["chunk-a1"]);
});

it("bm25 orders by score, breaks ties by chunk id, and honours the window", async () => {
  const store = new MemoryStore({
    documents: [
      document({
        versions: [
          version({
            chunks: [
              {
                anchors: [offset(0, 10)],
                chunkId: "chunk-z",
                tags: [],
                text: "postgres",
              },
              {
                anchors: [offset(0, 10)],
                chunkId: "chunk-m",
                tags: [],
                text: "postgres",
              },
              {
                anchors: [offset(0, 10)],
                chunkId: "chunk-a",
                tags: [],
                text: "postgres",
              },
            ],
          }),
        ],
      }),
    ],
  });

  const ranked = await store.search(
    options({ limitPerChannel: 2, query: "postgres" })
  );
  assert.deepEqual(
    ids(ranked.bm25),
    ["chunk-a", "chunk-m"],
    "equal scores sort by chunk id before the window is cut"
  );
});

it("the vector channel ranks by cosine and skips unembedded chunks", async () => {
  const store = new MemoryStore({ documents: corpus() });
  const result = await store.search(
    options({ query: "zzzz", queryEmbedding: [1, 0] })
  );

  assert.deepEqual(ids(result.bm25), [], "the text has no bm25 term");
  assert.deepEqual(ids(result.vector), ["chunk-e", "chunk-f"]);
  const [first, second] = result.vector;
  assert.ok(first !== undefined && second !== undefined);
  assert.ok(
    (first.vectorScore ?? 0) > (second.vectorScore ?? 0),
    "cosine similarity orders the vector channel"
  );
  assert.ok(
    !ids(result.vector).includes("chunk-g"),
    "a chunk without an embedding cannot be ranked by the vector channel"
  );
});

it("embedQuery normalises, is deterministic, and abstains on no tokens", () => {
  const store = new MemoryStore({ documents: [] });

  assert.equal(store.embedQuery("!!!"), null, "no tokens means no direction");
  const first = store.embedQuery("postgres restart");
  const second = store.embedQuery("postgres restart");
  assert.deepEqual(first, second, "the same text embeds identically");
  assert.ok(first !== null);
  assert.equal(first?.length, 64);
  const norm = Math.sqrt((first ?? []).reduce((sum, v) => sum + v * v, 0));
  assert.ok(Math.abs(norm - 1) < 1e-9, "the hashing embedder normalises");

  assert.deepEqual(
    hashEmbed("postgres restart"),
    first,
    "embedQuery is the exported hashing embedder at the default width"
  );
});

it("a chunk without anchors cannot be constructed", () => {
  assert.throws(
    () =>
      new MemoryStore({
        documents: [
          document({
            versions: [
              version({
                chunks: [
                  { anchors: [], chunkId: "chunk-x", tags: [], text: "x" },
                ],
              }),
            ],
          }),
        ],
      }),
    (error: unknown) =>
      error instanceof RetrievalStoreError &&
      error.kind === "invalid-input" &&
      /anchors|provenance/iu.test(error.message)
  );
});

it("the search boundary refuses impossible options", () => {
  const base = {
    filters: {
      includeSuperseded: false,
      pathPrefixes: [],
      sourceIds: [],
      tags: [],
    },
    limitPerChannel: 1,
    namespace: "default",
    query: "postgres",
    queryEmbedding: null,
  };
  const decode = Schema.decodeUnknownResult(SearchOptionsSchema);

  assert.equal(decode(base)._tag, "Success");
  const impossible = [
    { ...base, limitPerChannel: 0 },
    { ...base, limitPerChannel: 1.5 },
    { ...base, filters: { ...base.filters, tags: [3] } },
    { ...base, queryEmbedding: [Number.NaN] },
  ];
  for (const bad of impossible) {
    assert.equal(decode(bad)._tag, "Failure", JSON.stringify(bad));
  }
});

it("document inputs are decoded before they reach the store", () => {
  const decode = Schema.decodeUnknownResult(MemoryStoreOptionsSchema);
  assert.equal(decode({ documents: [document()] })._tag, "Success");
  const unknownKind = {
    ...document(),
    source: { ...document().source, kind: "banana" },
  };
  assert.equal(decode({ documents: [unknownKind] })._tag, "Failure");
});

it("the seed file loads documents and rejects malformed files", async ({
  onTestFinished,
}) => {
  const dir = await mkdtemp(path.join(tmpdir(), "retrieval-seed-"));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  const good = path.join(dir, "seed.json");
  await writeFile(good, JSON.stringify({ documents: corpus() }));

  const store = memoryStoreFromSeedFile(good);
  assert.equal(store.size, 8);

  const missing = path.join(dir, "missing.json");
  assert.throws(() => memoryStoreFromSeedFile(missing), /unreadable/u);

  const wrong = path.join(dir, "wrong.json");
  await writeFile(wrong, JSON.stringify({ notDocuments: true }));
  assert.throws(() => memoryStoreFromSeedFile(wrong), /documents/u);
});
