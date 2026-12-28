import { describe, expect, test } from "vitest";

import { runStyleFixtureEval } from "../../eval/style-corpus.ts";

describe("style retrieval eval", () => {
  test("meets the synthetic style thresholds over all channels", () => {
    const report = runStyleFixtureEval();
    expect(report).toMatchObject({
      dataset: "synthetic-style-v1",
      k: 3,
      passed: true,
      queries: 7,
    });
    expect(report.scores.mrr).toBeGreaterThanOrEqual(report.thresholds.mrr);
    expect(report.scores.precision).toBeGreaterThanOrEqual(
      report.thresholds.precision
    );
    expect(report.scores.recall).toBeGreaterThanOrEqual(
      report.thresholds.recall
    );
  });

  test("fails the gate without a corpus or query observations", () => {
    expect(runStyleFixtureEval([], []).passed).toBe(false);
  });
});
