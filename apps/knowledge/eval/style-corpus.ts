import {
  corpusStrategyReport,
  DEFAULT_RETRIEVAL_CONFIG,
  runCorpusEval,
} from "./compare.ts";
import type { EvalChunk, EvalCorpusQuery } from "./corpus.ts";
import type { MetricSet } from "./metrics.ts";

export const STYLE_TOP_K = 3;
const example = (id: string, text: string): EvalChunk => ({
  docId: id,
  id,
  text,
});

// Entirely invented; the real holdout must be kept and run inside the homelab.
const examples = [
  example(
    "mail-follow-up",
    "Quick follow-up on the invoice. Could you send the updated copy by Thursday? No rush if it needs another day."
  ),
  example(
    "mail-review",
    "Thanks for reviewing the proposal. I folded your comments into the second section. Could you take one last look?"
  ),
  example(
    "mail-planning",
    "Coming out of the planning call, here's what I took away: the date holds, and I owe you a smaller budget by Friday."
  ),
  example(
    "imessage-pickup",
    "yep, outside by the side door. text when you're ready for pickup"
  ),
  example(
    "imessage-dinner",
    "dinner still good? getting there around seven, give or take"
  ),
  example(
    "imessage-running-late",
    "running late, train stalled. start without me if you need to"
  ),
  example(
    "post-tooling",
    "I thought the best part of the workshop would be the new tooling. It was actually the checklist I wrote afterward, when I had to decide what mattered."
  ),
  example(
    "post-reflection",
    "A month into keeping a paper calendar, the interesting part isn't what I added. It's what I stopped pretending would fit."
  ),
  example(
    "post-garden",
    "The garden did fine while I was away. Turns out the tomatoes needed less supervision and more room. I probably did, too."
  ),
];

const query = (
  id: string,
  text: string,
  relevant: string[]
): EvalCorpusQuery => ({
  answerable: relevant.length > 0,
  id,
  query: text,
  relevantChunks: relevant,
  relevantDocs: relevant,
});

const queries = [
  query("q1", "email follow-up asking a vendor for a revised invoice copy", [
    "mail-follow-up",
  ]),
  query("q2", "email after a proposal review asking for a last look", [
    "mail-review",
  ]),
  query("q3", "quick text confirming pickup and which door", [
    "imessage-pickup",
  ]),
  query("q4", "imessage to friends about running late for dinner", [
    "imessage-dinner",
    "imessage-running-late",
  ]),
  query(
    "q5",
    "published workshop retrospective about tooling and what mattered",
    ["post-tooling"]
  ),
  query("q6", "personal blog reflection on vegetable garden tomatoes", [
    "post-garden",
  ]),
  query("q7", "quadratic xenolith", []),
];

export const STYLE_THRESHOLDS: MetricSet = {
  mrr: 0.8,
  precision: 0.25,
  recall: 0.8,
};

export const passesStyleThresholds = (scores: MetricSet) =>
  scores.mrr >= STYLE_THRESHOLDS.mrr &&
  scores.precision >= STYLE_THRESHOLDS.precision &&
  scores.recall >= STYLE_THRESHOLDS.recall;

export const runStyleFixtureEval = (
  chunks: EvalChunk[] = examples,
  cases: EvalCorpusQuery[] = queries
) => {
  const report = runCorpusEval(chunks, cases, {
    ...DEFAULT_RETRIEVAL_CONFIG,
    k: STYLE_TOP_K,
  });
  const hybrid = corpusStrategyReport(report, "fused");
  return {
    dataset: "synthetic-style-v1",
    k: STYLE_TOP_K,
    noAnswerCorrectRate: hybrid.noAnswerCorrectRate,
    passed: passesStyleThresholds(hybrid.aggregate),
    queries: cases.length,
    scores: hybrid.aggregate,
    thresholds: STYLE_THRESHOLDS,
  };
};
