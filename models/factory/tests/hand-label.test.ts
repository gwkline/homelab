// @effect-diagnostics asyncFunction:off -- synthetic hand-label sessions
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { describe, expect, it } from "vitest";

import {
  acceptLabel,
  loadHandLabels,
  runHandLabelSession,
  shuffleRows,
} from "../src/hand-label.ts";

describe("hand-label order", () => {
  it("walks a message-id list in a seeded random order", () => {
    const ids = ["m1", "m2", "m3", "m4", "m5"];
    const first = shuffleRows(ids, 7);
    const second = shuffleRows(ids, 7);
    expect(first).toEqual(second);
    expect(first).not.toEqual(ids);
    expect([...first].toSorted()).toEqual([...ids].toSorted());
  });

  it("requires an explicit key and does not accept Enter as archive", () => {
    expect(() => acceptLabel("", "archive", false)).toThrow(/explicit/u);
    expect(acceptLabel("w", "archive", false)).toBe("wait_for_gavin");
  });

  it("fsyncs each label, re-prompts on a bad key, and resumes after interrupt", async () => {
    const dir = await mkdtemp(nodePath.join(tmpdir(), "hand-label-"));
    const votesPath = nodePath.join(dir, "gate_v2_hand_labels.jsonl");
    const prompts = [
      {
        from: "Pat <pat@example.test>",
        id: "m1",
        snippet: "one",
        subject: "one",
        suggested: "archive",
      },
      {
        from: "Pat <pat@example.test>",
        id: "m2",
        snippet: "two",
        subject: "two",
        suggested: "archive",
      },
    ];
    const answers = ["", "nope", "w", null];
    const first = await runHandLabelSession({
      ask: async () => answers.shift() ?? null,
      prompts,
      suggestions: false,
      votesPath,
      write: () => {},
    });
    expect(first.interrupted).toBe(true);
    expect(first.votes).toEqual([{ id: "m1", label: "wait_for_gavin" }]);
    expect(await readFile(votesPath, "utf-8")).toBe(
      `${JSON.stringify({ id: "m1", label: "wait_for_gavin" })}\n`
    );

    const resumed = await runHandLabelSession({
      ask: async () => "a",
      prompts,
      suggestions: false,
      votesPath,
      write: () => {},
    });
    expect(resumed.interrupted).toBe(false);
    expect(await loadHandLabels(votesPath)).toEqual([
      { id: "m1", label: "wait_for_gavin" },
      { id: "m2", label: "archive" },
    ]);
  });
});
