// @effect-diagnostics asyncFunction:off -- synthetic A/B files
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { describe, expect, it } from "vitest";

import {
  chooseSide,
  collectVotesCli,
  prepareDetectPairs,
  prepareKeepItems,
  preparePreferPairs,
  scoreDetect,
  scorePrefer,
  writeAbRun,
} from "../src/blind-ab.ts";

describe("blind A/B harness", () => {
  it("writes unlabeled pairs, keeps the key separate, and scores channel win rates", async () => {
    const holdout = [
      {
        id: "e1",
        channel: "email",
        prompt: "Reply about lunch",
        real: "sure, noon",
      },
      {
        id: "t1",
        channel: "text",
        prompt: "Text that I am late",
        real: "running late",
      },
    ];
    const challenger = [
      {
        id: "e1",
        channel: "email",
        prompt: "Reply about lunch",
        text: "noon works",
      },
      {
        id: "t1",
        channel: "text",
        prompt: "Text that I am late",
        text: "late",
      },
    ];
    const baseline = [
      {
        id: "e1",
        channel: "email",
        prompt: "Reply about lunch",
        text: "I can do noon.",
      },
      {
        id: "t1",
        channel: "text",
        prompt: "Text that I am late",
        text: "I will be late.",
      },
    ];
    const prepared = preparePreferPairs({
      holdout,
      challenger,
      baseline,
      seed: 1,
    });
    expect(prepared.pairs[0]).not.toHaveProperty("challenger");
    expect(JSON.stringify(prepared.pairs)).not.toContain("challenger");
    const dir = await mkdtemp(nodePath.join(tmpdir(), "ab-"));
    await writeAbRun({
      outDir: dir,
      pairs: prepared.pairs,
      key: prepared.key,
      repoRoot: null,
    });
    const votes = prepared.key.map((entry) =>
      JSON.stringify({ id: entry.id, preferred: entry.challenger })
    );
    await writeFile(nodePath.join(dir, "votes.jsonl"), `${votes.join("\n")}\n`);
    const report = await scorePrefer({
      keyPath: nodePath.join(dir, "key.json"),
      votesPath: nodePath.join(dir, "votes.jsonl"),
      minDecided: 2,
    });
    expect((report.overall as { winRate: number }).winRate).toBe(1);
    expect((report.byChannel as { email: { wins: number } }).email.wins).toBe(
      1
    );
    const pairs = JSON.parse(
      await readFile(nodePath.join(dir, "pairs.json"), "utf-8")
    ) as {
      A: string;
      B: string;
    }[];
    expect(pairs).toHaveLength(2);
  });

  it("scores real-vs-model detection without putting the key in the pairs file", async () => {
    const prepared = prepareDetectPairs({
      holdout: [
        { id: "e1", channel: "email", prompt: "Reply", real: "real mail" },
      ],
      model: [
        { id: "e1", channel: "email", prompt: "Reply", text: "model mail" },
      ],
      seed: 2,
    });
    const dir = await mkdtemp(nodePath.join(tmpdir(), "detect-"));
    await writeAbRun({
      outDir: dir,
      pairs: prepared.pairs,
      key: prepared.key,
      repoRoot: null,
    });
    const [key] = prepared.key;
    if (key === undefined) {
      throw new Error("missing key");
    }
    await writeFile(
      nodePath.join(dir, "votes.jsonl"),
      `${JSON.stringify({ id: key.id, real: key.real })}\n`
    );
    const report = await scoreDetect({
      keyPath: nodePath.join(dir, "key.json"),
      votesPath: nodePath.join(dir, "votes.jsonl"),
    });
    expect((report.overall as { accuracy: number }).accuracy).toBe(1);
    const pairsText = await readFile(nodePath.join(dir, "pairs.json"), "utf-8");
    expect(pairsText).not.toContain('"real"');
  });

  it("rates only the candidate generations in keep mode", () => {
    const items = prepareKeepItems({
      holdout: [{ channel: "email", id: "e1", prompt: "Reply" }],
      candidate: [
        { channel: "email", id: "e1", prompt: "Reply", text: "candidate only" },
      ],
    });
    expect(items).toEqual([
      { channel: "email", id: "e1", prompt: "Reply", text: "candidate only" },
    ]);
    expect(JSON.stringify(items)).not.toContain("base");
  });

  it("does not alternate seeded sides on every row", () => {
    const sides = [0, 1, 2, 3, 4, 5].map((index) => chooseSide(1, index));
    const alternating = sides.every((side, index) => side === index % 2);
    expect(alternating).toBe(false);
  });

  it("refuses a votes path inside the git checkout", async () => {
    await expect(
      collectVotesCli({
        mode: "keep",
        pairsPath: "/tmp/missing-pairs.json",
        repoRoot: "/workspace",
        votesPath: "/workspace/models/factory/votes.jsonl",
      })
    ).rejects.toThrow(/git checkout/u);
  });
});
