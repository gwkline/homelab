import { performance } from "node:perf_hooks";

import { Effect } from "effect";
import * as Schema from "effect/Schema";

import { diversifyByDocument } from "../src/search/diversify.ts";
import {
  DEFAULT_RRF_K,
  DEFAULT_WINDOW_SIZE,
  fuseReciprocalRank,
} from "../src/search/fusion.ts";
import {
  DEFAULT_EF_SEARCH,
  DEFAULT_VECTOR_LIMIT,
} from "../src/search/pgvector.ts";
import type { EvalChunk, EvalCorpusQuery } from "./corpus.ts";
import { docOfChunk } from "./corpus.ts";
import type { EvalQuery } from "./fixtures.ts";
import {
  citationAccuracyAtK,
  meanMetricSet,
  MetricSetSchema,
  metricsFor,
  noAnswerCorrectness,
} from "./metrics.ts";
import type { MetricSet } from "./metrics.ts";
import { buildBm25Index, channelScores, topIdsAboveThreshold } from "./rank.ts";

/** Eval cutoff: metrics are computed within the top k of each strategy. */
export const EVAL_K = 5;

export const STRATEGIES = ["bm25-only", "vector-only", "fused"] as const;
export const StrategyNameSchema = Schema.Literals(STRATEGIES);
export type StrategyName = typeof StrategyNameSchema.Type;

/** Retrieval configuration recorded with every run so runs stay comparable. */
export const RetrievalConfigSchema = Schema.Struct({
  abstainBelow: Schema.mutableKey(
    Schema.Struct({
      bm25: Schema.mutableKey(Schema.Number),
      vector: Schema.mutableKey(Schema.Number),
    })
  ),
  k: Schema.mutableKey(Schema.Number),
  rrfK: Schema.mutableKey(Schema.Number),
  vectorCandidateCount: Schema.mutableKey(Schema.Number),
  /** HNSW `ef_search` for the vector channel. */
  vectorEfSearch: Schema.mutableKey(Schema.Number),
  windowSize: Schema.mutableKey(Schema.Number),
});
export type RetrievalConfig = typeof RetrievalConfigSchema.Type;

export const DEFAULT_RETRIEVAL_CONFIG: RetrievalConfig = {
  // bm25 floor 0: any real term evidence counts. vector floor 0.2: tuned
  // between hashed-embedding collision noise (<= 0.167 on this corpus) and
  // the weakest true vector match (0.359); revisit when the corpus grows.
  abstainBelow: { bm25: 0, vector: 0.2 },
  k: EVAL_K,
  rrfK: DEFAULT_RRF_K,
  vectorCandidateCount: DEFAULT_VECTOR_LIMIT,
  vectorEfSearch: DEFAULT_EF_SEARCH,
  windowSize: DEFAULT_WINDOW_SIZE,
};

export const topKFor = (
  query: EvalQuery,
  strategy: StrategyName,
  k: number
): string[] => {
  if (strategy === "bm25-only") {
    return query.channels.bm25.slice(0, k);
  }
  if (strategy === "vector-only") {
    return query.channels.vector.slice(0, k);
  }
  return Effect.runSync(
    fuseReciprocalRank([
      { candidates: query.channels.bm25, channel: "bm25" },
      { candidates: query.channels.vector, channel: "vector" },
    ])
  )
    .slice(0, k)
    .map((candidate) => candidate.chunkId);
};

export const StrategyReportSchema = Schema.Struct({
  aggregate: Schema.mutableKey(MetricSetSchema),
  perQuery: Schema.mutableKey(
    Schema.Record(Schema.String, Schema.mutableKey(MetricSetSchema))
  ),
  strategy: Schema.mutableKey(StrategyNameSchema),
});
export type StrategyReport = typeof StrategyReportSchema.Type;

export const ComparisonReportSchema = Schema.Struct({
  k: Schema.mutableKey(Schema.Number),
  strategies: Schema.mutableKey(
    Schema.mutable(Schema.Array(StrategyReportSchema))
  ),
});
export type ComparisonReport = typeof ComparisonReportSchema.Type;

/** Compare BM25-only, vector-only, and fused retrieval over the fixtures. */
export const compareChannels = (
  queries: EvalQuery[],
  k: number = EVAL_K
): ComparisonReport => {
  const strategies: StrategyReport[] = [];
  for (const strategy of STRATEGIES) {
    const perQuery: Record<string, MetricSet> = {};
    for (const query of queries) {
      perQuery[query.id] = metricsFor(
        topKFor(query, strategy, k),
        query.relevant,
        k
      );
    }
    strategies.push({
      aggregate: meanMetricSet(Object.values(perQuery)),
      perQuery,
      strategy,
    });
  }
  return { k, strategies };
};

export const strategyReport = (
  report: ComparisonReport,
  strategy: StrategyName
): StrategyReport => {
  const found = report.strategies.find((s) => s.strategy === strategy);
  if (!found) {
    throw new Error(`eval: missing report for strategy "${strategy}"`);
  }
  return found;
};

/** Fused mode abstains only when both channels abstain: fusion reorders, it does not rescore. */
export const corpusTopKFor = (
  index: ReturnType<typeof buildBm25Index>,
  chunks: EvalChunk[],
  query: EvalCorpusQuery,
  strategy: StrategyName,
  config: RetrievalConfig
): string[] => {
  const { bm25, vector } = channelScores(index, chunks, query);
  const bm25Ids = topIdsAboveThreshold(
    bm25,
    config.k,
    config.abstainBelow.bm25
  );
  const vectorIds = topIdsAboveThreshold(
    vector,
    config.k,
    config.abstainBelow.vector
  );
  if (strategy === "bm25-only") {
    return bm25Ids;
  }
  if (strategy === "vector-only") {
    return vectorIds;
  }
  const fused = Effect.runSync(
    fuseReciprocalRank(
      [
        { candidates: bm25Ids, channel: "bm25" },
        { candidates: vectorIds, channel: "vector" },
      ],
      { k: config.rrfK, windowSize: config.windowSize }
    )
  );
  return diversifyByDocument(
    fused,
    (candidate) => docOfChunk.get(candidate.chunkId) ?? candidate.chunkId,
    config.k
  ).map((candidate) => candidate.chunkId);
};

const CorpusQueryResultSchema = Schema.Struct({
  abstained: Schema.mutableKey(Schema.Boolean),
  citationAccuracy: Schema.mutableKey(Schema.Number),
  latencyMs: Schema.mutableKey(Schema.Number),
  metrics: Schema.mutableKey(MetricSetSchema),
  queryId: Schema.mutableKey(Schema.String),
  returned: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String))),
});
export type CorpusQueryResult = typeof CorpusQueryResultSchema.Type;

export const CorpusStrategyReportSchema = Schema.Struct({
  /** Averaged over answerable queries only. */
  aggregate: Schema.mutableKey(MetricSetSchema),
  citationAccuracy: Schema.mutableKey(Schema.Number),
  latencyMs: Schema.mutableKey(
    Schema.Struct({
      max: Schema.mutableKey(Schema.Number),
      mean: Schema.mutableKey(Schema.Number),
    })
  ),
  noAnswerCorrectRate: Schema.mutableKey(Schema.Number),
  perQuery: Schema.mutableKey(
    Schema.Record(Schema.String, Schema.mutableKey(CorpusQueryResultSchema))
  ),
  strategy: Schema.mutableKey(StrategyNameSchema),
});
export type CorpusStrategyReport = typeof CorpusStrategyReportSchema.Type;

export const CorpusReportSchema = Schema.Struct({
  k: Schema.mutableKey(Schema.Number),
  retrievalConfig: Schema.mutableKey(RetrievalConfigSchema),
  strategies: Schema.mutableKey(
    Schema.mutable(Schema.Array(CorpusStrategyReportSchema))
  ),
});
export type CorpusReport = typeof CorpusReportSchema.Type;

const mean = (values: number[]): number =>
  values.length === 0
    ? 0
    : values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Metrics aggregate over answerable queries; unanswerable ones feed
 * `noAnswerCorrectRate`. Latency is informational, never thresholded.
 */
export const runCorpusEval = (
  chunks: EvalChunk[],
  queries: EvalCorpusQuery[],
  config: RetrievalConfig = DEFAULT_RETRIEVAL_CONFIG
): CorpusReport => {
  const index = buildBm25Index(chunks);
  const strategies: CorpusStrategyReport[] = [];
  for (const strategy of STRATEGIES) {
    const perQuery: Record<string, CorpusQueryResult> = {};
    const answerableMetrics: MetricSet[] = [];
    const answerableCitations: number[] = [];
    const noAnswerCorrect: number[] = [];
    let totalLatency = 0;
    let maxLatency = 0;
    for (const query of queries) {
      const started = performance.now();
      const returned = corpusTopKFor(index, chunks, query, strategy, config);
      const latencyMs = performance.now() - started;
      totalLatency += latencyMs;
      if (latencyMs > maxLatency) {
        maxLatency = latencyMs;
      }
      const metrics = query.answerable
        ? metricsFor(returned, query.relevantChunks, config.k)
        : { mrr: 0, precision: 0, recall: 0 };
      const citation = query.answerable
        ? citationAccuracyAtK(
            returned,
            query.relevantDocs,
            (chunkId) => docOfChunk.get(chunkId),
            config.k
          )
        : 0;
      if (query.answerable) {
        answerableMetrics.push(metrics);
        answerableCitations.push(citation);
      } else {
        noAnswerCorrect.push(noAnswerCorrectness(returned.length));
      }
      perQuery[query.id] = {
        abstained: returned.length === 0,
        citationAccuracy: citation,
        latencyMs,
        metrics,
        queryId: query.id,
        returned,
      };
    }
    const meanLatency =
      queries.length === 0 ? 0 : totalLatency / queries.length;
    strategies.push({
      aggregate: meanMetricSet(answerableMetrics),
      citationAccuracy: mean(answerableCitations),
      latencyMs: {
        max: maxLatency,
        mean: meanLatency,
      },
      noAnswerCorrectRate: mean(noAnswerCorrect),
      perQuery,
      strategy,
    });
  }
  return { k: config.k, retrievalConfig: config, strategies };
};

export const corpusStrategyReport = (
  report: CorpusReport,
  strategy: StrategyName
): CorpusStrategyReport => {
  const found = report.strategies.find((s) => s.strategy === strategy);
  if (!found) {
    throw new Error(`eval: missing corpus report for strategy "${strategy}"`);
  }
  return found;
};
