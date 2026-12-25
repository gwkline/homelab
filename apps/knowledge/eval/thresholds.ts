import * as Schema from "effect/Schema";

import type { ComparisonReport, CorpusReport } from "./compare.ts";
import { corpusStrategyReport, strategyReport } from "./compare.ts";

export const StrategyThresholdsSchema = Schema.Struct({
  mrrAtK: Schema.mutableKey(Schema.Number),
  noAnswerCorrectRate: Schema.mutableKey(Schema.Number),
  recallAtK: Schema.mutableKey(Schema.Number),
});
export type StrategyThresholds = typeof StrategyThresholdsSchema.Type;

export const EvalThresholdsSchema = Schema.Struct({
  corpus: Schema.mutableKey(StrategyThresholdsSchema),
  fixtures: Schema.mutableKey(
    Schema.Struct({
      mrrAtK: Schema.mutableKey(Schema.Number),
      recallAtK: Schema.mutableKey(Schema.Number),
    })
  ),
});
export type EvalThresholds = typeof EvalThresholdsSchema.Type;

/**
 * Floors for the fused strategy, pinned at the current deterministic outcome so
 * any drop fails. Raise a floor when retrieval improves; never lower one to pass.
 * Citation accuracy (corpus-size dependent) and latency are not gated.
 */
export const EVAL_THRESHOLDS: EvalThresholds = {
  corpus: { mrrAtK: 0.8, noAnswerCorrectRate: 1, recallAtK: 0.9 },
  fixtures: { mrrAtK: 0.8, recallAtK: 0.8 },
};

export const ThresholdFailureSchema = Schema.Struct({
  actual: Schema.mutableKey(Schema.Number),
  check: Schema.mutableKey(Schema.String),
  required: Schema.mutableKey(Schema.Number),
  scope: Schema.mutableKey(Schema.String),
});
export type ThresholdFailure = typeof ThresholdFailureSchema.Type;

export const ThresholdResultSchema = Schema.Struct({
  failures: Schema.mutableKey(
    Schema.mutable(Schema.Array(ThresholdFailureSchema))
  ),
  passed: Schema.mutableKey(Schema.Boolean),
});
export type ThresholdResult = typeof ThresholdResultSchema.Type;

/** Fused must also not trail either single channel on corpus recall. */
export const evaluateThresholds = (
  corpus: CorpusReport,
  fixtures: ComparisonReport
): ThresholdResult => {
  const failures: ThresholdFailure[] = [];
  const check = (
    scope: string,
    checkName: string,
    actual: number,
    required: number
  ): void => {
    if (actual < required) {
      failures.push({ actual, check: checkName, required, scope });
    }
  };

  const fused = corpusStrategyReport(corpus, "fused");
  check(
    "corpus/fused",
    "recall@k",
    fused.aggregate.recall,
    EVAL_THRESHOLDS.corpus.recallAtK
  );
  check(
    "corpus/fused",
    "mrr@k",
    fused.aggregate.mrr,
    EVAL_THRESHOLDS.corpus.mrrAtK
  );
  check(
    "corpus/fused",
    "no-answer correctness",
    fused.noAnswerCorrectRate,
    EVAL_THRESHOLDS.corpus.noAnswerCorrectRate
  );
  const bm25 = corpusStrategyReport(corpus, "bm25-only");
  const vector = corpusStrategyReport(corpus, "vector-only");
  const bestSingleRecall = Math.max(
    bm25.aggregate.recall,
    vector.aggregate.recall
  );
  check(
    "corpus/fused",
    "recall not behind best single channel",
    fused.aggregate.recall,
    bestSingleRecall
  );

  const fusedFixtures = strategyReport(fixtures, "fused");
  check(
    "fixtures/fused",
    "recall@k",
    fusedFixtures.aggregate.recall,
    EVAL_THRESHOLDS.fixtures.recallAtK
  );
  check(
    "fixtures/fused",
    "mrr@k",
    fusedFixtures.aggregate.mrr,
    EVAL_THRESHOLDS.fixtures.mrrAtK
  );

  return { failures, passed: failures.length === 0 };
};
