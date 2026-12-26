import assert from "node:assert/strict";

import { it } from "@effect/vitest";

import { GOLDEN_DOCS, GOLDEN_QUERIES } from "../../eval/golden-set.ts";
import type { GoldenDoc, GoldenQuery } from "../../eval/golden-set.ts";
import {
  REAL_EVAL_THRESHOLDS,
  evaluateGoldenSet,
  gateRealEval,
  scoreGoldenQuery,
} from "../../eval/real-eval.ts";
import type {
  ChunkRecord,
  RetrievalStore,
} from "../../server/retrieval/store.ts";

const docs = new Map(GOLDEN_DOCS.map((doc) => [doc.externalId, doc]));
const citation = (
  doc: GoldenDoc,
  commit = doc.commitSha
): Pick<ChunkRecord, "source" | "version"> => ({
  source: {
    kind: "github",
    path: doc.externalId,
    sourceId: doc.repo,
    url: `https://github.com/${doc.repo}/blob/${commit}/${doc.externalId}`,
  },
  version: {
    commit,
    createdAt: "2026-01-01T00:00:00Z",
    status: "current",
    versionId: commit,
  },
});

it("scores distinct documents at K without rewarding repeated chunks", () => {
  const [first, second, unrelated] = GOLDEN_DOCS;
  assert.ok(first && second && unrelated);
  const query: GoldenQuery = {
    category: "multi-doc-incident",
    id: "test",
    question: "incident",
    relevantExternalIds: [first.externalId, second.externalId],
  };
  assert.deepEqual(
    scoreGoldenQuery(
      query,
      docs,
      [citation(unrelated), citation(first), citation(first), citation(second)],
      3
    ),
    {
      citationAccuracy: 1,
      mrrAtK: 0.5,
      noAnswerCorrectRate: null,
      recallAtK: 0.5,
    }
  );
  assert.deepEqual(scoreGoldenQuery(query, docs, [], 3), {
    citationAccuracy: null,
    mrrAtK: 0,
    noAnswerCorrectRate: null,
    recallAtK: 0,
  });
});

it("rejects stale, missing, or misleading citation metadata even for the right document", () => {
  const doc = GOLDEN_DOCS.find((entry) => entry.superseded !== undefined);
  assert.ok(doc?.superseded);
  const current = citation(doc);
  const query: GoldenQuery = {
    category: "stale-conflict",
    id: "test",
    question: "current",
    relevantExternalIds: [doc.externalId],
  };
  assert.equal(scoreGoldenQuery(query, docs, [current], 5).citationAccuracy, 1);
  for (const invalid of [
    citation(doc, doc.superseded.commitSha),
    {
      ...current,
      source: {
        ...current.source,
        url: citation(doc, doc.superseded.commitSha).source.url,
      },
    },
    { ...current, source: { ...current.source, url: "https://example.com" } },
    { ...current, version: { ...current.version, commit: null } },
    {
      ...current,
      version: { ...current.version, status: "superseded" as const },
    },
  ]) {
    const score = scoreGoldenQuery(query, docs, [invalid], 5);
    assert.equal(score.recallAtK, 1);
    assert.equal(score.citationAccuracy, 0);
  }
});

it("gates every required metric and fails when a metric is missing", () => {
  assert.deepEqual(gateRealEval(REAL_EVAL_THRESHOLDS), {
    failures: [],
    passed: true,
  });
  const { failures, passed } = gateRealEval({
    citationAccuracy: 0,
    mrrAtK: 0,
    noAnswerCorrectRate: null,
    recallAtK: 0,
  });
  assert.equal(passed, false);
  assert.equal(failures.length, 4);
});

const chunkFor = (doc: GoldenDoc, namespace: string): ChunkRecord => ({
  ...citation(doc),
  anchors: [{ end: 1, start: 0, type: "offset" }],
  chunkId: doc.externalId,
  documentId: doc.externalId,
  embedding: null,
  namespace,
  provenance: {
    ingestedAt: "2026-01-01T00:00:00Z",
    ingestionEventId: "fixture",
  },
  tags: [],
  text: doc.content,
  title: doc.title,
});

it("runs all three modes and categories without Postgres or a network provider", async () => {
  const queries = new Map(
    GOLDEN_QUERIES.map((query) => [query.question, query])
  );
  let embeds = 0;
  let searches = 0;
  const store: RetrievalStore = {
    embedQuery: () => {
      embeds += 1;
      return [1];
    },
    search: ({
      filters,
      limitPerChannel,
      namespace,
      query,
      queryEmbedding,
    }) => {
      searches += 1;
      assert.equal(namespace, "eval-test");
      assert.equal(filters.includeSuperseded, false);
      assert.equal(limitPerChannel, 10);
      const expected = queries.get(query);
      assert.ok(expected);
      const candidates = (
        expected.relevantExternalIds.length === 0
          ? GOLDEN_DOCS.slice(0, 1)
          : expected.relevantExternalIds.map((id) => docs.get(id))
      ).map((doc) => {
        assert.ok(doc);
        return chunkFor(doc, namespace);
      });
      const supported = expected.category !== "unanswerable";
      return Promise.resolve({
        bm25: candidates.map((chunk) => ({
          bm25Score: supported ? 10 : 0,
          chunk,
          vectorScore: null,
        })),
        vector:
          queryEmbedding === null
            ? []
            : candidates.map((chunk) => ({
                bm25Score: null,
                chunk,
                vectorScore: supported ? 1 : 0.1,
              })),
      });
    },
  };
  const report = await evaluateGoldenSet(store, {
    k: 5,
    namespace: "eval-test",
  });
  assert.equal(searches, 55 * 3);
  assert.equal(embeds, 55 * 2);
  assert.equal(report.gate.passed, true);
  assert.deepEqual(
    report.reports.map(({ mode }) => mode),
    ["hybrid", "bm25", "vector"]
  );
  for (const { overall, perCategory } of report.reports) {
    assert.equal(overall.recallAtK, 1);
    assert.equal(overall.mrrAtK, 1);
    assert.equal(overall.citationAccuracy, 1);
    assert.equal(overall.noAnswerCorrectRate, 1);
    assert.equal(perCategory["unanswerable"]?.queries, 10);
    assert.equal(perCategory["stale-conflict"]?.citationAccuracy, 1);
    assert.ok(overall.latencyMs.p95 !== null && overall.latencyMs.p95 >= 0);
  }
});

it("fails closed if vector queries cannot embed", async () => {
  const store: RetrievalStore = {
    embedQuery: () => null,
    search: () => Promise.resolve({ bm25: [], vector: [] }),
  };
  await assert.rejects(
    evaluateGoldenSet(store, { k: 5, namespace: "eval-test" }),
    /query embedding unavailable/u
  );
});
