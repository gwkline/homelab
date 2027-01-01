import { it } from "@effect/vitest";
import { fakeLayer, fakePostgres } from "@homelab/pg/fake";
import type {
  FakeAnswer,
  FakeColumn,
  FakeResponder,
  FakeRow,
} from "@homelab/pg/fake";
import { layerConfig } from "@homelab/pg/live";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";
import { assert } from "vitest";

import { migrateKnowledgeSchema } from "../../src/schema/index.ts";
import {
  buildBackfillCountQuery,
  buildEfSearchStatement,
  buildPgvectorSearchQuery,
  countChunksNeedingBackfill,
  DEFAULT_EF_SEARCH,
  DEFAULT_VECTOR_LIMIT,
  DISTANCE_OPERATOR,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  hnswRecall,
  parseAnchors,
  parseBackfillCounts,
  parsePgvectorRows,
  PGVECTOR_EXACT_SCAN_GUARD,
  PgvectorError,
  searchPgvector,
  searchPgvectorExact,
  toPgvectorLiteral,
  validateQueryEmbedding,
} from "../../src/search/pgvector.ts";
import type { PgvectorErrorKind } from "../../src/search/pgvector.ts";
import { insertChunkFixtures } from "../live-fixtures.ts";

const vectorAt = (index: number): number[] => {
  const vector = Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0);
  vector[index] = 1;
  return vector;
};

const withFake = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient>,
  fake = fakePostgres()
): Effect.Effect<A, E | SqlError> => Effect.provide(effect, fakeLayer(fake));

const failureKind = <A, E>(
  effect: Effect.Effect<A, E>,
  kind: PgvectorErrorKind
) =>
  Effect.gen(function* expect() {
    const error = yield* Effect.flip(effect);
    assert.ok(
      error instanceof PgvectorError,
      `expected a PgvectorError, got ${String(error)}`
    );
    assert.equal(error.kind, kind);
  });

const CHUNK_COLUMNS: readonly FakeColumn[] = [
  { name: "chunk_id" },
  { name: "document_id" },
  { name: "version_id" },
  { name: "namespace" },
  { name: "text" },
  { name: "anchors" },
  { name: "distance" },
];

const COUNT_COLUMNS: readonly FakeColumn[] = [
  { name: "total" },
  { name: "missing_embedding" },
  { name: "model_mismatch" },
  { name: "ready" },
];

const chunkAnswer = (rows: readonly FakeRow[]): FakeAnswer => ({
  _tag: "rows",
  columns: CHUNK_COLUMNS,
  rows,
});

const chunkResponder =
  (rows: readonly FakeRow[]): FakeResponder =>
  (query) => {
    if (query.text.startsWith('SELECT "chunk_id"')) {
      return chunkAnswer(rows);
    }
    return { _tag: "rows", columns: [], rows: [] };
  };

const emptyFake = (): ReturnType<typeof fakePostgres> => fakePostgres();

it.effect(
  "builder binds embedding/namespace/model/limit, ranks with cosine distance",
  () =>
    Effect.gen(function* build() {
      const embedding = vectorAt(0);
      const built = yield* buildPgvectorSearchQuery(embedding, {
        limit: 5,
        namespace: "homelab-docs",
      });

      assert.deepEqual(built.params, [
        toPgvectorLiteral(embedding),
        ["homelab-docs"],
        EMBEDDING_MODEL,
        5,
        [],
      ]);
      assert.ok(
        built.text.includes(
          `("embedding" ${DISTANCE_OPERATOR} $1::vector) AS distance`
        ),
        `must rank with cosine distance: ${built.text}`
      );
      assert.ok(
        built.text.includes(
          `ORDER BY "embedding" ${DISTANCE_OPERATOR} $1::vector ASC`
        ),
        "cosine distance sorts ascending (lower = better)"
      );
      assert.ok(built.text.includes("LIMIT $4"), "candidate count must bind");
      assert.ok(
        built.text.includes(
          '(cardinality($2::text[]) = 0 OR "namespace" = ANY($2))'
        )
      );
      assert.ok(built.text.includes('"embedding_model" = $3'));
      assert.ok(built.text.includes('"embedding" IS NOT NULL'));
      assert.ok(built.text.includes('"valid_to" IS NULL'));
    })
);

it.effect(
  "builder defaults: namespace default, live chunks only, limit 10",
  () =>
    Effect.gen(function* build() {
      const built = yield* buildPgvectorSearchQuery(vectorAt(1));
      assert.deepEqual(built.params, [
        toPgvectorLiteral(vectorAt(1)),
        ["default"],
        EMBEDDING_MODEL,
        DEFAULT_VECTOR_LIMIT,
        [],
      ]);
      assert.ok(built.text.includes('"valid_to" IS NULL'));
    })
);

it.effect("builder includeSuperseded drops the active-version predicate", () =>
  Effect.gen(function* build() {
    const built = yield* buildPgvectorSearchQuery(vectorAt(1), {
      includeSuperseded: true,
    });
    assert.ok(!built.text.includes('"valid_to" IS NULL'));
  })
);

it.effect(
  "builder rejects bad embeddings, namespaces, models, limits before any SQL",
  () =>
    Effect.gen(function* build() {
      yield* failureKind(buildPgvectorSearchQuery([]), "invalid-embedding");
      yield* failureKind(
        buildPgvectorSearchQuery([1, 2, 3]),
        "invalid-embedding"
      );
      yield* failureKind(
        buildPgvectorSearchQuery(Array.from({ length: 384 }, () => 0)),
        "invalid-embedding"
      );
      yield* failureKind(
        buildPgvectorSearchQuery(
          vectorAt(0).map((v, i) => (i === 7 ? Number.NaN : v))
        ),
        "invalid-embedding"
      );
      yield* failureKind(
        buildPgvectorSearchQuery(vectorAt(0), { namespace: "bad namespace!" }),
        "invalid-namespace"
      );
      yield* failureKind(
        buildPgvectorSearchQuery(vectorAt(0), { embeddingModel: "a b" }),
        "invalid-model"
      );
      for (const bad of [0, -3, 2.5, Number.NaN]) {
        yield* failureKind(
          buildPgvectorSearchQuery(vectorAt(0), { limit: bad }),
          "invalid-limit"
        );
      }
    })
);

it.effect("validateQueryEmbedding names the model and expected width", () =>
  Effect.gen(function* validate() {
    const error = yield* Effect.flip(
      validateQueryEmbedding(Array.from({ length: 768 }, () => 0.1))
    );
    assert.equal(error.kind, "invalid-embedding");
    assert.match(error.message, /768 dimensions, expected 384/u);
    assert.match(error.message, /BAAI\/bge-small-en-v1\.5/u);
    assert.match(error.message, /re-embed/u);
    yield* failureKind(validateQueryEmbedding(null), "invalid-embedding");
    yield* failureKind(validateQueryEmbedding([]), "invalid-embedding");
    yield* failureKind(
      validateQueryEmbedding(vectorAt(0).map((v, i) => (i === 1 ? "x" : v))),
      "invalid-embedding"
    );
    yield* failureKind(
      validateQueryEmbedding(
        vectorAt(0).map((v, i) => (i === 1 ? Infinity : v))
      ),
      "invalid-embedding"
    );
    yield* failureKind(
      validateQueryEmbedding(Array.from({ length: 384 }, () => 0)),
      "invalid-embedding"
    );
  })
);

it("toPgvectorLiteral serializes the pgvector text format", () => {
  assert.equal(toPgvectorLiteral([1, 0.5, -0.25]), "[1,0.5,-0.25]");
});

it.effect(
  "ef_search statement is validated and inlined (SET cannot bind)",
  () =>
    Effect.gen(function* build() {
      assert.equal(
        yield* buildEfSearchStatement(80),
        "SET LOCAL hnsw.ef_search = 80"
      );
      assert.equal(
        yield* buildEfSearchStatement(DEFAULT_EF_SEARCH),
        "SET LOCAL hnsw.ef_search = 40"
      );
      for (const bad of [0, -1, 1.5, Number.NaN]) {
        yield* failureKind(buildEfSearchStatement(bad), "invalid-ef-search");
      }
    })
);

it.effect(
  "searchPgvector runs ef_search + SELECT in one transaction, maps hits",
  () => {
    const embedding = vectorAt(0);
    const rows: readonly FakeRow[] = [
      [
        "chunk-1",
        "doc-1",
        "v1",
        "default",
        "first",
        '[{"type":"offset","start":0,"end":9},{"type":"heading","value":"Setup"}]',
        "0.1",
      ],
      ["chunk-2", "doc-1", "v1", "default", "second", "[]", "0.4"],
    ];
    const fake = fakePostgres(chunkResponder(rows));
    return Effect.gen(function* search() {
      const hits = yield* withFake(
        searchPgvector(embedding, {
          efSearch: 80,
          limit: 2,
          namespace: "default",
        }),
        fake
      );

      assert.deepEqual(
        fake.queries().map((query) => query.text),
        [
          "BEGIN",
          "SET LOCAL hnsw.ef_search = 80",
          (yield* buildPgvectorSearchQuery(embedding, { limit: 2 })).text,
          "COMMIT",
        ]
      );
      const select = fake.queries().at(2);
      // The driver encodes the numeric limit in binary, so only the text
      // parameters are readable through the fake's wire protocol.
      assert.equal(select?.parameters[0], toPgvectorLiteral(embedding));
      assert.equal(select?.parameters[1], '{"default"}');
      assert.equal(select?.parameters[2], EMBEDDING_MODEL);
      assert.equal(select?.parameters.length, 5);
      assert.deepEqual(hits, [
        {
          anchors: [
            { end: 9, start: 0, type: "offset" },
            { type: "heading", value: "Setup" },
          ],
          chunkId: "chunk-1",
          distance: 0.1,
          documentId: "doc-1",
          namespace: "default",
          rank: 1,
          text: "first",
          versionId: "v1",
        },
        {
          anchors: [],
          chunkId: "chunk-2",
          distance: 0.4,
          documentId: "doc-1",
          namespace: "default",
          rank: 2,
          text: "second",
          versionId: "v1",
        },
      ]);
    });
  }
);

it.effect(
  "searchPgvectorExact forces a sequential scan and never sets ef_search",
  () => {
    const embedding = vectorAt(2);
    const fake = fakePostgres(() => ({ _tag: "rows", columns: [], rows: [] }));
    return Effect.gen(function* search() {
      const hits = yield* withFake(
        searchPgvectorExact(embedding, { efSearch: 5, limit: 3 }),
        fake
      );

      assert.deepEqual(
        fake.queries().map((query) => query.text),
        [
          "BEGIN",
          PGVECTOR_EXACT_SCAN_GUARD,
          (yield* buildPgvectorSearchQuery(embedding, { limit: 3 })).text,
          "COMMIT",
        ]
      );
      assert.ok(
        !fake.queries().some((query) => query.text.includes("ef_search")),
        "exact path must not touch ef_search"
      );
      assert.deepEqual(hits, []);
    });
  }
);

it.effect("searchPgvectorExact rolls back on a query failure", () => {
  const fake = fakePostgres((query) =>
    query.text.startsWith("SELECT")
      ? { _tag: "error", message: "boom", code: "XX000" }
      : { _tag: "rows", columns: [], rows: [] }
  );
  return Effect.gen(function* search() {
    const error = yield* Effect.flip(
      withFake(searchPgvectorExact(vectorAt(0)), fake)
    );
    assert.ok(error !== undefined);
    assert.equal(
      fake.queries().at(-1)?.text,
      "ROLLBACK",
      "a failed query must roll back its transaction"
    );
  });
});

it.effect("searchPgvector validates before opening a transaction", () => {
  const fake = emptyFake();
  return Effect.gen(function* search() {
    yield* failureKind(
      withFake(searchPgvector([1, 2]), fake),
      "invalid-embedding"
    );
    yield* failureKind(
      withFake(searchPgvector(vectorAt(0), { efSearch: 0 }), fake),
      "invalid-ef-search"
    );
    yield* failureKind(
      withFake(searchPgvector(vectorAt(0), { limit: 0 }), fake),
      "invalid-limit"
    );
    assert.deepEqual(
      fake.queries(),
      [],
      "no connection is checked out for invalid input"
    );
  });
});

const validRow = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  anchors: [],
  chunk_id: "a",
  distance: 0.2,
  document_id: "d",
  namespace: "n",
  text: "t",
  version_id: "v",
  ...overrides,
});

it.effect("parsePgvectorRows rejects malformed rows and broken anchors", () =>
  Effect.gen(function* parse() {
    yield* failureKind(
      parsePgvectorRows([validRow({ chunk_id: undefined })]),
      "invalid-row"
    );
    yield* failureKind(
      parsePgvectorRows([validRow({ document_id: null })]),
      "invalid-row"
    );
    yield* failureKind(
      parsePgvectorRows([validRow({ version_id: 9 })]),
      "invalid-row"
    );
    yield* failureKind(
      parsePgvectorRows([validRow({ namespace: "" })]),
      "invalid-row"
    );
    yield* failureKind(
      parsePgvectorRows([validRow({ distance: "far" })]),
      "invalid-row"
    );
    yield* failureKind(
      parsePgvectorRows([validRow({ anchors: undefined })]),
      "invalid-anchors"
    );
    yield* failureKind(
      parsePgvectorRows([validRow({ anchors: [{ type: "banana" }] })]),
      "invalid-anchors"
    );
    yield* failureKind(
      parsePgvectorRows([
        validRow({ anchors: [{ start: -1, type: "offset" }] }),
      ]),
      "invalid-anchors"
    );
    yield* failureKind(
      parsePgvectorRows([validRow({ anchors: "not json{{{" })]),
      "invalid-anchors"
    );
    yield* failureKind(parseAnchors("not json{{{", "ctx"), "invalid-anchors");
  })
);

it.effect(
  "parsePgvectorRows coerces missing text, parses JSON-string anchors",
  () =>
    Effect.gen(function* parse() {
      const hits = yield* parsePgvectorRows([
        {
          anchors: '[{"type":"heading","value":"Intro"}]',
          chunk_id: "a",
          distance: 0.5,
          document_id: "d",
          namespace: "n",
          version_id: "v",
        },
      ]);
      assert.deepEqual(hits[0], {
        anchors: [{ type: "heading", value: "Intro" }],
        chunkId: "a",
        distance: 0.5,
        documentId: "d",
        namespace: "n",
        rank: 1,
        text: "",
        versionId: "v",
      });
    })
);

it.effect(
  "backfill counts expose missing embeddings and model migrations",
  () =>
    Effect.gen(function* count() {
      const built = yield* buildBackfillCountQuery("default");
      assert.deepEqual(built.params, ["default", EMBEDDING_MODEL]);
      assert.ok(built.text.includes('FILTER (WHERE "embedding" IS NULL)'));
      assert.ok(built.text.includes('"embedding_model" <> $2'));

      const counts = yield* parseBackfillCounts("default", EMBEDDING_MODEL, {
        missing_embedding: 2,
        model_mismatch: "1",
        ready: 3,
        total: 6,
      });
      assert.deepEqual(counts, {
        embeddingModel: EMBEDDING_MODEL,
        missingEmbedding: 2,
        modelMismatch: 1,
        namespace: "default",
        ready: 3,
        total: 6,
      });

      const fake = fakePostgres((query) =>
        query.text.startsWith("SELECT")
          ? {
              _tag: "rows",
              columns: COUNT_COLUMNS,
              rows: [["4", "0", "4", "0"]],
            }
          : { _tag: "rows", columns: [], rows: [] }
      );
      const live = yield* withFake(
        countChunksNeedingBackfill("default", "other-model"),
        fake
      );
      assert.equal(live.modelMismatch, 4);
      assert.equal(live.ready, 0);
    })
);

it.effect("backfill counts reject malformed rows", () =>
  Effect.gen(function* count() {
    yield* failureKind(
      parseBackfillCounts("default", EMBEDDING_MODEL, {}),
      "invalid-count"
    );
    yield* failureKind(
      parseBackfillCounts("default", EMBEDDING_MODEL, {
        missing_embedding: -1,
        model_mismatch: 0,
        ready: 0,
        total: 1,
      }),
      "invalid-count"
    );
    yield* failureKind(
      parseBackfillCounts("default", EMBEDDING_MODEL, {
        missing_embedding: 0n,
        model_mismatch: 0n,
        ready: 0n,
        total: BigInt(Number.MAX_SAFE_INTEGER) + 1n,
      }),
      "invalid-count"
    );
  })
);

// Exact top-3 by cosine for query e1: fix-1 (1.0), fix-2 (~0.994), fix-5
// (~0.707). Recomputed brute-force as ground truth for the HNSW comparison.
const FIXTURE: readonly { embedding: readonly number[]; id: string }[] = [
  { embedding: [1, 0, 0, 0], id: "fix-1" },
  { embedding: [0.9, 0.1, 0, 0], id: "fix-2" },
  { embedding: [0, 1, 0, 0], id: "fix-3" },
  { embedding: [0, 0, 1, 0], id: "fix-4" },
  { embedding: [0.7, 0.7, 0, 0], id: "fix-5" },
  { embedding: [0, 0, 0, 1], id: "fix-6" },
];
const FIXTURE_QUERY = [1, 0, 0, 0];

const cosine = (a: readonly number[], b: readonly number[]): number => {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
    normA += (a[i] ?? 0) ** 2;
    normB += (b[i] ?? 0) ** 2;
  }
  return dot / Math.sqrt(normA * normB);
};

const byCosineThenId = (
  a: { cosine: number; id: string },
  b: { cosine: number; id: string }
): number => {
  if (a.cosine !== b.cosine) {
    return b.cosine - a.cosine;
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id < b.id ? -1 : 1;
};

const exactTopK = (query: readonly number[], k: number): string[] =>
  FIXTURE.map(({ embedding, id }) => ({ cosine: cosine(query, embedding), id }))
    .toSorted(byCosineThenId)
    .slice(0, k)
    .map((entry) => entry.id);

const EXACT_TOP_3 = ["fix-1", "fix-2", "fix-5"];

it("exact top-k over the deterministic fixture matches brute-force cosine", () => {
  assert.deepEqual(exactTopK(FIXTURE_QUERY, 3), EXACT_TOP_3);
  assert.deepEqual(exactTopK(FIXTURE_QUERY, 6), [
    "fix-1",
    "fix-2",
    "fix-5",
    "fix-3",
    "fix-4",
    "fix-6",
  ]);
});

it("hnswRecall compares approximate top-k against exact ground truth", () => {
  assert.equal(hnswRecall(EXACT_TOP_3, EXACT_TOP_3), 1);
  assert.equal(hnswRecall(["fix-1", "fix-3", "fix-6"], EXACT_TOP_3), 1 / 3);
  assert.equal(hnswRecall(["fix-2", "fix-1"], EXACT_TOP_3), 2 / 3);
  assert.equal(hnswRecall([], EXACT_TOP_3), 0);
  assert.equal(hnswRecall([], []), 1);
  assert.equal(hnswRecall(["fix-1", "fix-1", "fix-2"], EXACT_TOP_3), 2 / 3);
});

const padToDimensions = (
  vector: readonly number[],
  dimensions: number
): number[] => [
  ...vector,
  ...Array.from({ length: dimensions - vector.length }, () => 0),
];

const fixtureRow = (id: string, distance: number): FakeRow => [
  id,
  `doc-${id}`,
  "v1",
  "default",
  `${id} text`,
  '[{"type":"offset","start":0,"end":4}]',
  String(distance),
];

const fixtureDistances: Record<string, number> = {
  "fix-1": 0,
  "fix-2": 1 - 0.9 / Math.sqrt(0.82),
  "fix-3": 1,
  "fix-4": 1,
  "fix-5": 1 - 0.7 / Math.sqrt(0.98),
  "fix-6": 1,
};

it.effect(
  "HNSW vs exact on the deterministic fixture through the full search path",
  () => {
    const exactRows: readonly FakeRow[] = EXACT_TOP_3.map((id) =>
      fixtureRow(id, fixtureDistances[id] ?? 1)
    );
    const hnswRows: readonly FakeRow[] = ["fix-1", "fix-3", "fix-6"].map((id) =>
      fixtureRow(id, fixtureDistances[id] ?? 1)
    );

    // The builder requires the indexed dimension; the fixture math is
    // dimension-independent.
    const paddedQuery = padToDimensions(FIXTURE_QUERY, EMBEDDING_DIMENSIONS);
    return Effect.gen(function* search() {
      const exactHits = yield* withFake(
        searchPgvectorExact(paddedQuery, { limit: 3 }),
        fakePostgres(chunkResponder(exactRows))
      );
      const hnswHits = yield* withFake(
        searchPgvector(paddedQuery, { efSearch: 2, limit: 3 }),
        fakePostgres(chunkResponder(hnswRows))
      );

      assert.deepEqual(
        exactHits.map((hit) => hit.chunkId),
        EXACT_TOP_3
      );
      assert.equal(
        hnswRecall(
          hnswHits.map((hit) => hit.chunkId),
          exactHits.map((hit) => hit.chunkId)
        ),
        1 / 3
      );
    });
  }
);

// Live-DB integration: runs only when DATABASE_URL is set.
const hasLiveDb = Boolean(process.env["DATABASE_URL"]);

it.live.skipIf(!hasLiveDb)(
  "integration: migration + HNSW recall vs exact top-k on the fixture",
  () =>
    Effect.gen(function* integration() {
      const sql = yield* SqlClient.SqlClient;
      yield* migrateKnowledgeSchema;
      const namespace = "pgvector-test";
      yield* sql.unsafe("DELETE FROM chunks WHERE namespace = $1", [namespace]);

      yield* insertChunkFixtures([
        ...FIXTURE.map(({ embedding, id }) => ({
          chunkId: id,
          documentId: `doc-${id}`,
          embedding: toPgvectorLiteral(
            padToDimensions(embedding, EMBEDDING_DIMENSIONS)
          ),
          embeddingModel: EMBEDDING_MODEL,
          namespace,
          text: `${id} text`,
        })),
        // Another model generation and a missing embedding must never
        // surface in results (model migration / missing embedding).
        {
          chunkId: "fix-other-model",
          documentId: "doc-other",
          embedding: toPgvectorLiteral(
            padToDimensions(FIXTURE_QUERY, EMBEDDING_DIMENSIONS)
          ),
          embeddingModel: "other-model-v0",
          namespace,
          text: "other model text",
        },
        {
          chunkId: "fix-null",
          documentId: "doc-null",
          embeddingModel: EMBEDDING_MODEL,
          namespace,
          text: "null text",
        },
      ]);

      const paddedQuery = padToDimensions(FIXTURE_QUERY, EMBEDDING_DIMENSIONS);
      const exact = yield* searchPgvectorExact(paddedQuery, {
        limit: 3,
        namespace,
      });
      // >= fixture size: HNSW must be exhaustive here.
      const hnsw = yield* searchPgvector(paddedQuery, {
        efSearch: 40,
        limit: 3,
        namespace,
      });

      assert.deepEqual(
        exact.map((hit) => hit.chunkId),
        EXACT_TOP_3,
        "exact sequential scan must reproduce brute-force ground truth"
      );
      const recall = hnswRecall(
        hnsw.map((hit) => hit.chunkId),
        exact.map((hit) => hit.chunkId)
      );
      assert.equal(
        recall,
        1,
        `HNSW recall vs exact top-3 on the fixture was ${recall}`
      );
      const counts = yield* countChunksNeedingBackfill(
        namespace,
        EMBEDDING_MODEL
      );
      assert.deepEqual(
        [
          counts.total,
          counts.ready,
          counts.modelMismatch,
          counts.missingEmbedding,
        ],
        [8, 6, 1, 1]
      );

      yield* sql.unsafe("DELETE FROM chunks WHERE namespace = $1", [namespace]);
    }).pipe(Effect.provide(layerConfig())),
  30_000
);
