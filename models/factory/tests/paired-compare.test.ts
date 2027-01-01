// @effect-diagnostics asyncFunction:off -- synthetic prediction files
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { describe, expect, it } from "vitest";

import { comparePredictionFiles } from "../src/paired-compare.ts";

const writeJsonl = async (path: string, rows: readonly unknown[]) => {
  await writeFile(
    path,
    `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`
  );
};

describe("paired compare", () => {
  it("maps legacy labels and reports headline inbox-zero metrics", async () => {
    const dir = await mkdtemp(nodePath.join(tmpdir(), "paired-"));
    const rowsA = [
      {
        d: Date.UTC(2024, 1, 1),
        id: "1",
        y_pred: "respond",
        y_true: "respond",
      },
      {
        d: Date.UTC(2025, 1, 1),
        id: "2",
        y_pred: "reply",
        y_true: "wait_for_gavin",
      },
      {
        d: Date.UTC(2026, 8, 20),
        govdash: true,
        id: "3",
        y_pred: "archive",
        y_true: "archive",
      },
      {
        d: Date.UTC(2026, 8, 21),
        filter_archive: true,
        id: "4",
        y_pred: "unsubscribe",
        y_true: "unsubscribe",
      },
      {
        d: Date.UTC(2026, 8, 22),
        filter_handled: true,
        id: "5",
        y_pred: "archive",
        y_true: "archive",
      },
    ];
    const rowsB = rowsA.map((row) => ({ ...row, y_pred: "archive" }));
    await writeJsonl(nodePath.join(dir, "a.jsonl"), rowsA);
    await writeJsonl(nodePath.join(dir, "b.jsonl"), rowsB);
    const report = await comparePredictionFiles({
      nBoot: 200,
      pathA: nodePath.join(dir, "a.jsonl"),
      pathB: nodePath.join(dir, "b.jsonl"),
      seed: 1,
    });
    expect(report.n).toBe(3);
    expect(report.operatingPopulation).toBe("post-filter-inbox");
    const overall = report.overall as {
      aInbox: { autoClearRate: number; needsGavinRecall: number };
    };
    expect(overall.aInbox.needsGavinRecall).toBe(1);
    expect(overall.aInbox.autoClearRate).toBeCloseTo(1 / 3);
    const byEra = report.byEra as Record<string, { n: number } | null>;
    expect(byEra["pre-2025"]?.n).toBe(1);
    expect(byEra["2025-to-2026-09-14"]?.n).toBe(1);
    expect(byEra["from-2026-09-15"]?.n).toBe(1);
    expect((report.filterHandled as { n: number }).n).toBe(2);
    expect((report.govdash as { n: number }).n).toBe(1);
  });

  it("keeps a v2 archive prediction as archive when the file has no legacy labels", async () => {
    const dir = await mkdtemp(nodePath.join(tmpdir(), "paired-v2-"));
    const rows = [
      {
        d: Date.UTC(2026, 8, 20),
        id: "a1",
        y_pred: "archive",
        y_true: "archive",
      },
      {
        d: Date.UTC(2026, 8, 21),
        id: "a2",
        y_pred: "archive",
        y_true: "archive",
      },
    ];
    await writeJsonl(nodePath.join(dir, "a.jsonl"), rows);
    await writeJsonl(nodePath.join(dir, "b.jsonl"), rows);
    const report = await comparePredictionFiles({
      nBoot: 200,
      pathA: nodePath.join(dir, "a.jsonl"),
      pathB: nodePath.join(dir, "b.jsonl"),
      seed: 1,
    });
    const overall = report.overall as {
      a: { byClass: { archive?: { precision: number; recall: number } } };
    };
    expect(overall.a.byClass.archive?.precision).toBe(1);
    expect(overall.a.byClass.archive?.recall).toBe(1);
  });

  it("scores bInbox from B's p_needs_gavin, not A's", async () => {
    const dir = await mkdtemp(nodePath.join(tmpdir(), "paired-scores-"));
    const rowsA = [
      {
        d: Date.UTC(2026, 8, 20),
        id: "n1",
        p_needs_gavin: 0.9,
        y_pred: "reply",
        y_true: "reply",
      },
      {
        d: Date.UTC(2026, 8, 21),
        id: "n2",
        p_needs_gavin: 0.1,
        y_pred: "archive",
        y_true: "archive",
      },
    ];
    const rowsB = [
      { ...rowsA[0], p_needs_gavin: 0.2, y_pred: "archive" },
      { ...rowsA[1], p_needs_gavin: 0.8, y_pred: "reply" },
    ];
    const invertedB = rowsB.map((row) => ({
      ...row,
      p_needs_gavin: 1 - (row.p_needs_gavin ?? 0),
    }));
    await writeJsonl(nodePath.join(dir, "a.jsonl"), rowsA);
    await writeJsonl(nodePath.join(dir, "b.jsonl"), rowsB);
    await writeJsonl(nodePath.join(dir, "b-inverted.jsonl"), invertedB);
    const first = await comparePredictionFiles({
      nBoot: 200,
      pathA: nodePath.join(dir, "a.jsonl"),
      pathB: nodePath.join(dir, "b.jsonl"),
      seed: 1,
    });
    const second = await comparePredictionFiles({
      nBoot: 200,
      pathA: nodePath.join(dir, "a.jsonl"),
      pathB: nodePath.join(dir, "b-inverted.jsonl"),
      seed: 1,
    });
    const curveOf = (report: Record<string, unknown>) =>
      (
        report.overall as {
          bInbox: {
            curve: readonly { threshold: number; needsGavinRecall: number }[];
          };
        }
      ).bInbox.curve;
    expect(curveOf(first)).not.toEqual(curveOf(second));
    expect(
      (first.overall as { aInbox: { curve: unknown } }).aInbox.curve
    ).toEqual((second.overall as { aInbox: { curve: unknown } }).aInbox.curve);
  });
});
