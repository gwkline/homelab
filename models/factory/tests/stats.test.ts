import { describe, expect, it } from "vitest";

import { mapLabel, parseClassConfig } from "../src/classifier-classes.ts";
import {
  classificationReport,
  decidedVotesForPower,
  detectionReport,
  eraOf,
  inboxZeroReport,
  keepRateReport,
  pairedBootstrap,
  winRateReport,
} from "../src/stats.ts";

const config = parseClassConfig(
  {
    autoClear: ["archive", "unsubscribe", "not-needed"],
    labels: ["reply", "wait_for_gavin", "archive", "unsubscribe"],
    legacyMap: {
      archive: "not-needed",
      "mark-read": "not-needed",
      respond: "reply",
    },
    needsGavin: ["reply", "wait_for_gavin"],
  },
  "fixture"
);

describe("classification stats", () => {
  it("maps legacy v4 labels and scores the four inbox-zero classes", () => {
    expect(mapLabel("respond", config, "t")).toBe("reply");
    expect(mapLabel("archive", config, "t")).toBe("archive");
    expect(mapLabel("archive", config, "t", true)).toBe("not-needed");
    expect(mapLabel("mark-read", config, "t")).toBe("not-needed");
    const yTrue = ["reply", "wait_for_gavin", "archive", "unsubscribe"];
    const yPred = ["reply", "archive", "archive", "unsubscribe"];
    const report = classificationReport(yTrue, yPred, config.labels);
    expect(report.byClass.reply?.recall).toBe(1);
    expect(report.byClass.unsubscribe?.precision).toBe(1);
    const inbox = inboxZeroReport({
      autoClear: config.autoClear,
      needsGavin: config.needsGavin,
      yPred,
      yTrue,
    });
    expect(inbox.needsGavinRecall).toBe(0.5);
    expect(inbox.autoClearRate).toBe(0.75);
    expect(inbox.needsGavinInterval).not.toBeNull();
  });

  it("places era boundaries on the documented cut points", () => {
    expect(eraOf(Date.UTC(2024, 11, 31))).toBe("pre-2025");
    expect(eraOf(Date.UTC(2025, 0, 1))).toBe("2025-to-2026-09-14");
    expect(eraOf(1_789_435_199_999)).toBe("2025-to-2026-09-14");
    expect(eraOf(1_789_435_200_000)).toBe("from-2026-09-15");
  });

  it("picks the operating threshold that meets the recall goal", () => {
    const yTrue = ["reply", "reply", "archive", "archive", "archive"];
    const scores = [0.9, 0.8, 0.2, 0.1, 0.05];
    const yPred = scores.map((score) => (score >= 0.5 ? "reply" : "archive"));
    const inbox = inboxZeroReport({
      autoClear: config.autoClear,
      needsGavin: config.needsGavin,
      scores,
      yPred,
      yTrue,
    });
    expect(inbox.operating.meetsRecallGoal).toBe(true);
    expect(inbox.operating.autoClearRate).toBeGreaterThanOrEqual(0.6);
    expect(inbox.curve.length).toBeGreaterThan(1);
  });
});

describe("paired bootstrap", () => {
  it("keeps a zero delta inside the CI when both systems match", () => {
    const yTrue = [
      "reply",
      "reply",
      "archive",
      "archive",
      "archive",
      "archive",
    ];
    const same = pairedBootstrap({
      labels: config.labels,
      nBoot: 200,
      seed: 7,
      yPredA: yTrue,
      yPredB: yTrue,
      yTrue,
    });
    expect(same.deltas.accuracy?.delta).toBe(0);
    expect(same.deltas.accuracy?.excludesZero).toBe(false);
  });

  it("flags a paired accuracy win whose CI excludes 0", () => {
    const yTrue = Array.from({ length: 40 }, (_, i) =>
      i < 10 ? "reply" : "archive"
    );
    const perfect = [...yTrue];
    const alwaysArchive = yTrue.map(() => "archive");
    const report = pairedBootstrap({
      labels: ["reply", "archive"],
      nBoot: 400,
      seed: 3,
      yPredA: perfect,
      yPredB: alwaysArchive,
      yTrue,
    });
    expect(report.a.accuracy).toBe(1);
    expect(report.deltas.accuracy?.delta).toBeGreaterThan(0);
    expect(report.deltas.accuracy?.excludesZero).toBe(true);
    expect(report.deltas["reply.recall"]?.delta).toBe(1);
  });
});

describe("vote sample sizes", () => {
  it("needs about 49 decided votes for 70% and 90 for 65%", () => {
    expect(decidedVotesForPower(0.7)).toBe(49);
    expect(decidedVotesForPower(0.65)).toBe(90);
  });

  it("reports remaining votes and a Wilson interval", () => {
    const report = winRateReport({
      losses: 10,
      minDecided: 90,
      targetWinRate: 0.7,
      ties: 4,
      wins: 20,
    });
    expect(report.decided).toBe(30);
    expect(report.votesNeededForTarget).toBe(60);
    expect(report.votesNeededForPower70).toBe(19);
    expect(report.interval?.lower).toBeGreaterThan(0.4);
    expect(report.reachedTarget).toBe(false);
  });

  it("scores detection and keep rates against the goal bars", () => {
    expect(
      detectionReport({ correct: 12, maxAccuracy: 0.6, n: 20 }).atOrBelowMax
    ).toBe(false);
    expect(
      keepRateReport({ keep: 8, minKeepRate: 0.4, n: 20 }).reachedTarget
    ).toBe(false);
  });

  it("does not promote a point estimate whose CI misses the bar", () => {
    const wins = winRateReport({
      losses: 26,
      minDecided: 90,
      targetWinRate: 0.7,
      ties: 0,
      wins: 64,
    });
    expect(wins.winRate).toBeGreaterThan(0.7);
    expect(wins.interval?.lower).toBeLessThan(0.7);
    expect(wins.reachedTarget).toBe(false);
    const keep = keepRateReport({ keep: 9, minKeepRate: 0.4, n: 20 });
    expect(keep.keepRate).toBeGreaterThan(0.4);
    expect(keep.interval?.lower).toBeLessThan(0.4);
    expect(keep.reachedTarget).toBe(false);
  });
});
