import { it } from "@effect/vitest";
import { fakeLayer, fakePostgres } from "@homelab/pg/fake";
import type { FakeColumn, FakeResponder, FakeRow } from "@homelab/pg/fake";
import { Effect } from "effect";
import type { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";
import { assert } from "vitest";

import {
  BM25_INDEX_NAME,
  Bm25Error,
  buildBm25SearchQuery,
  parseBm25Rows,
  searchBm25,
} from "../../src/search/bm25.ts";
import type { Bm25ErrorKind } from "../../src/search/bm25.ts";

const withFake = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient>,
  fake = fakePostgres()
): Effect.Effect<A, E | SqlError> => Effect.provide(effect, fakeLayer(fake));

const failureKind = <A, E>(effect: Effect.Effect<A, E>, kind: Bm25ErrorKind) =>
  Effect.gen(function* expect() {
    const error = yield* Effect.flip(effect);
    assert.ok(
      error instanceof Bm25Error,
      `expected a Bm25Error, got ${String(error)}`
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
  // The fake sends every column in its binary form, so a finite score must be
  // written as the big-endian float8 bytes describe() announces.
  { name: "score", typeOid: 701 },
];

// ASCII-only doubles keep the text wire round-trip exact: 0 and 2 encode to
// bytes below 0x80, which UTF-8 passes through unchanged.
const float8Text = (value: number): string => {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(value);
  return bytes.toString("latin1");
};

const chunkRow = (chunkId: string, score: number): FakeRow => [
  chunkId,
  "doc-1",
  "v1",
  "default",
  "alpha text",
  "[]",
  float8Text(score),
];

const emptyResponder =
  (columns: readonly FakeColumn[]): FakeResponder =>
  () => ({ _tag: "rows", columns, rows: [] });

it.effect(
  "builder binds query/namespace/limit and ranks the final index shape",
  () =>
    Effect.gen(function* build() {
      const built = yield* buildBm25SearchQuery("wireless headphones", {
        limit: 5,
        namespace: "homelab-docs",
      });

      assert.deepEqual(built.params, [
        "wireless headphones",
        "homelab-docs",
        5,
      ]);
      assert.ok(
        built.text.includes(
          `"text" <@> to_bm25query($1, '${BM25_INDEX_NAME}')`
        ),
        `missing <@> ranking against ${BM25_INDEX_NAME}: ${built.text}`
      );
      assert.ok(
        built.text.includes('FROM "chunks"'),
        "keyword channel must search the shared chunks table"
      );
      assert.ok(
        built.text.includes('WHERE "namespace" = $2'),
        "namespace filter must be a bind parameter"
      );
      assert.ok(
        built.text.includes('AND "valid_to" IS NULL'),
        "default query must target the partial index's live-chunk predicate"
      );
      assert.ok(
        built.text.includes(
          `ORDER BY ("text" <@> to_bm25query($1, '${BM25_INDEX_NAME}')) ASC`
        ),
        "top-k must order by the indexed score expression ascending"
      );
      assert.ok(built.text.includes("LIMIT $3"), "limit must bind");
      // Query text is a bind param, never interpolated into the SQL.
      assert.ok(!built.text.includes("wireless headphones"));
    })
);

it.effect(
  "builder defaults: namespace default, live chunks only, limit 10",
  () =>
    Effect.gen(function* build() {
      const built = yield* buildBm25SearchQuery("retirement savings");
      assert.deepEqual(built.params, ["retirement savings", "default", 10]);
      assert.ok(built.text.includes(`'${BM25_INDEX_NAME}'`));
      assert.ok(built.text.includes('AND "valid_to" IS NULL'));
    })
);

it.effect(
  "builder always searches live chunks, the only ones the index can rank",
  () =>
    Effect.gen(function* build() {
      const built = yield* buildBm25SearchQuery("q");
      assert.ok(built.text.includes('AND "valid_to" IS NULL'));
    })
);

it.effect("builder accepts a custom index name, rejects injection", () =>
  Effect.gen(function* build() {
    const ok = yield* buildBm25SearchQuery("q", {
      indexName: "chunks_alt_bm25",
    });
    assert.ok(ok.text.includes("to_bm25query($1, 'chunks_alt_bm25')"));

    yield* failureKind(
      buildBm25SearchQuery("q", {
        indexName: "chunks; DROP TABLE chunks;--",
      }),
      "input"
    );
    yield* failureKind(buildBm25SearchQuery("q", { indexName: "" }), "input");
  })
);

it.effect("builder rejects empty queries, bad namespaces, and bad limits", () =>
  Effect.gen(function* build() {
    for (const bad of ["", "   "]) {
      yield* failureKind(buildBm25SearchQuery(bad), "input");
    }
    yield* failureKind(
      buildBm25SearchQuery("q", { namespace: "bad namespace!" }),
      "input"
    );
    for (const bad of [0, -3, 2.5, Number.NaN]) {
      yield* failureKind(buildBm25SearchQuery("q", { limit: bad }), "input");
    }
  })
);

it.effect("query classes pass through verbatim as bind params", () =>
  Effect.gen(function* build() {
    // The database tokenizes and stems; any application-side mangling would
    // break provenance.
    const classes = [
      "KWREF-6087",
      "zzqqxw qwertyuiopvbx",
      "restart, failed; (check the logs)!",
      "running",
    ];
    for (const query of classes) {
      const built = yield* buildBm25SearchQuery(query);
      assert.equal(built.params[0], query);
      assert.ok(!built.text.includes(query), `interpolated: ${query}`);
    }
  })
);

const validRow = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  anchors: [{ end: 9, start: 0, type: "offset" }],
  chunk_id: "chunk-1",
  document_id: "doc-1",
  namespace: "default",
  score: -3.2,
  text: "alpha text",
  version_id: "v1",
  ...overrides,
});

it.effect(
  "parseBm25Rows maps rows to the citation contract with 1-based ranks",
  () =>
    Effect.gen(function* parse() {
      const hits = yield* parseBm25Rows([
        validRow(),
        validRow({
          anchors: '[{"type":"heading","value":"Setup"}]',
          chunk_id: "chunk-2",
          score: -1.1,
          text: undefined,
        }),
      ]);
      assert.deepEqual(hits, [
        {
          anchors: [{ end: 9, start: 0, type: "offset" }],
          chunkId: "chunk-1",
          documentId: "doc-1",
          namespace: "default",
          rank: 1,
          score: -3.2,
          text: "alpha text",
          versionId: "v1",
        },
        {
          anchors: [{ type: "heading", value: "Setup" }],
          chunkId: "chunk-2",
          documentId: "doc-1",
          namespace: "default",
          rank: 2,
          score: -1.1,
          text: "",
          versionId: "v1",
        },
      ]);
    })
);

it.effect("parseBm25Rows rejects malformed rows and broken anchors", () =>
  Effect.gen(function* parse() {
    yield* failureKind(
      parseBm25Rows([validRow({ chunk_id: undefined })]),
      "decode"
    );
    yield* failureKind(
      parseBm25Rows([validRow({ document_id: null })]),
      "decode"
    );
    yield* failureKind(parseBm25Rows([validRow({ version_id: 9 })]), "decode");
    yield* failureKind(parseBm25Rows([validRow({ namespace: "" })]), "decode");
    yield* failureKind(parseBm25Rows([validRow({ score: "high" })]), "decode");
    yield* failureKind(
      parseBm25Rows([validRow({ score: Number.NaN })]),
      "decode"
    );
    yield* failureKind(
      parseBm25Rows([validRow({ anchors: undefined })]),
      "decode"
    );
    yield* failureKind(
      parseBm25Rows([validRow({ anchors: [{ type: "banana" }] })]),
      "decode"
    );
    yield* failureKind(
      parseBm25Rows([validRow({ anchors: "not json{{{" })]),
      "decode"
    );
  })
);

it.effect(
  "searchBm25 returns hits best-first and sends the built query",
  () => {
    const fake = fakePostgres(() => ({
      _tag: "rows",
      columns: CHUNK_COLUMNS,
      rows: [chunkRow("chunk-1", 0), chunkRow("chunk-2", 2)],
    }));
    return Effect.gen(function* search() {
      const built = yield* buildBm25SearchQuery("network error", { limit: 2 });
      const hits = yield* withFake(
        searchBm25("network error", { limit: 2 }),
        fake
      );

      assert.deepEqual(
        hits.map((hit) => hit.chunkId),
        ["chunk-1", "chunk-2"]
      );
      assert.deepEqual(
        hits.map((hit) => hit.rank),
        [1, 2]
      );
      // Negative BM25: best (most negative) match sorts first; the builder's
      // ORDER BY is what the database executes, and rank follows row order.
      assert.ok(
        hits[0] !== undefined &&
          hits[1] !== undefined &&
          hits[0].score < hits[1].score
      );

      const select = fake.queries().at(-1);
      assert.equal(select?.text, built.text);
      // The driver encodes the numeric limit in binary, so only the text
      // parameters are readable through the fake's wire protocol.
      assert.deepEqual(select?.parameters.slice(0, 2), [
        "network error",
        "default",
      ]);
      assert.equal(select?.parameters.length, 3);
      assert.ok(select?.text.includes("<@> to_bm25query("));
      assert.ok(select?.text.includes("ORDER BY"));
      assert.ok(select?.text.includes("LIMIT $3"));
    });
  }
);

it.effect("searchBm25 returns an empty result, never fabrications", () => {
  const fake = fakePostgres(emptyResponder(CHUNK_COLUMNS));
  return Effect.gen(function* search() {
    const hits = yield* withFake(searchBm25("zzqqxw qwertyuiopvbx"), fake);
    assert.deepEqual(hits, []);
  });
});

it.effect("searchBm25 surfaces a database failure as its own kind", () => {
  const fake = fakePostgres(() => ({
    _tag: "error",
    message: "boom",
    code: "XX000",
  }));
  return Effect.gen(function* search() {
    yield* failureKind(withFake(searchBm25("q"), fake), "query");
  });
});

it.effect("searchBm25 validates before issuing any query", () => {
  const fake = fakePostgres();
  return Effect.gen(function* search() {
    yield* failureKind(withFake(searchBm25("   "), fake), "input");
    yield* failureKind(
      withFake(searchBm25("q", { namespace: "nope nope" }), fake),
      "input"
    );
    yield* failureKind(withFake(searchBm25("q", { limit: 0 }), fake), "input");
    assert.deepEqual(
      fake.queries(),
      [],
      "no statement reaches the database for invalid input"
    );
  });
});
