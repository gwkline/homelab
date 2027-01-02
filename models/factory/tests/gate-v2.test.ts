// @effect-diagnostics asyncFunction:off -- synthetic temp homes
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { describe, expect, it } from "vitest";

import {
  appendGateV2Slice,
  applyHandLabels,
  buildGateV2,
} from "../src/gate-v2.ts";

const writeJson = async (path: string, value: unknown) => {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
};

const writeJsonl = async (path: string, rows: readonly unknown[]) => {
  await writeFile(
    path,
    `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`
  );
};

const row = (
  id: string,
  thread: string,
  label: string,
  d: number,
  from = "Pat <pat@example.test>",
  extra: Record<string, unknown> = {}
) => ({
  d,
  from,
  id,
  label,
  snippet: "synthetic",
  subject: "synthetic",
  t: thread,
  ...extra,
});

const confirmPending = async (home: string) => {
  const pending = (
    await readFile(
      nodePath.join(home, "data", "gate_v2_pending.jsonl"),
      "utf-8"
    )
  )
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          id: string;
          label_source: string;
          suggested_label: string;
        }
    );
  return applyHandLabels({
    home,
    labels: pending
      .filter((entry) => entry.label_source === "pending")
      .map((entry) => ({ id: entry.id, label: entry.suggested_label })),
    repoRoot: null,
  });
};

describe("gate v2 builder", () => {
  it("splits by thread, drops v1 and train overlap, records eras, and flags filters", async () => {
    const home = await mkdtemp(nodePath.join(tmpdir(), "gate-v2-"));
    const data = nodePath.join(home, "data");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(data);
    const labeled = [
      row("v1-a", "thread-v1", "respond", Date.UTC(2026, 8, 20)),
      row("v1-b", "thread-v1", "archive", Date.UTC(2026, 8, 20)),
      row("tr-a", "thread-train", "respond", Date.UTC(2026, 8, 18)),
      row("g-r1", "thread-r1", "respond", Date.UTC(2026, 8, 16)),
      row("g-r2", "thread-r2", "respond", Date.UTC(2026, 8, 17)),
      row("g-r3", "thread-r3", "respond", Date.UTC(2026, 8, 20)),
      row("g-a1", "thread-r1", "archive", Date.UTC(2026, 8, 16)),
      row(
        "g-a2",
        "thread-f",
        "archive",
        Date.UTC(2026, 8, 19),
        "News <filter@example.test>"
      ),
      row("g-m1", "thread-m", "mark-read", Date.UTC(2026, 10, 2)),
      row(
        "g-f1",
        "thread-handled",
        "archive",
        Date.UTC(2026, 8, 22),
        "GitHub <gh@example.test>",
        {
          filter_handled: true,
        }
      ),
    ];
    await writeJsonl(nodePath.join(data, "labeled.jsonl"), labeled);
    await writeJson(nodePath.join(data, "gate_ids.json"), {
      ids: ["v1-a", "v1-b"],
    });
    await writeJsonl(nodePath.join(data, "train.jsonl"), [
      row("tr-a", "thread-train", "respond", Date.UTC(2024, 5, 1)),
    ]);
    await writeJson(nodePath.join(data, "filters.json"), {
      senders: ["filter@example.test"],
    });

    const pending = await buildGateV2({
      filterPath: nodePath.join(data, "filters.json"),
      home,
      labeledPath: nodePath.join(data, "labeled.jsonl"),
      sampleSize: 3,
      repoRoot: null,
      seed: 1,
      sourceCommit: "a".repeat(40),
      trainPaths: [nodePath.join(data, "train.jsonl")],
      v1GatePath: nodePath.join(data, "gate_ids.json"),
    });
    expect(pending.pending).toBe(true);
    const manifest = await confirmPending(home);

    expect(manifest.split).toBe("thread");
    expect(manifest.ids).not.toContain("v1-a");
    expect(manifest.ids).not.toContain("v1-b");
    expect(manifest.ids).not.toContain("tr-a");
    expect(manifest.ids.length).toBeGreaterThanOrEqual(3);
    expect(manifest.frozen.era_reply["from-2026-09-15"]).toBeGreaterThan(0);
    const frozen = (
      await readFile(nodePath.join(data, "gate_v2_frozen.jsonl"), "utf-8")
    )
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            d: number;
            filter_archive: boolean;
            filter_handled: boolean;
            id: string;
            label: string;
            snippet: string;
            subject: string;
          }
      );
    expect(frozen[0]?.subject).toBe("synthetic");
    expect(frozen[0]?.snippet).toBe("synthetic");
    expect(frozen.every((entry) => typeof entry.d === "number")).toBe(true);
    expect(
      frozen
        .filter((entry) => entry.id.startsWith("g-r"))
        .every((entry) => entry.label === "reply")
    ).toBe(true);
    expect(frozen.find((entry) => entry.id === "g-f1")?.filter_handled).toBe(
      true
    );
    expect(manifest.ids).toContain("g-f1");
    expect(
      await readFile(nodePath.join(data, "gate_ids.json"), "utf-8")
    ).toContain("v1-a");
  });

  it("appends a prospective slice without changing frozen rows or their sha256", async () => {
    const home = await mkdtemp(nodePath.join(tmpdir(), "gate-v2-"));
    const data = nodePath.join(home, "data");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(data);
    await writeJsonl(nodePath.join(data, "labeled.jsonl"), [
      row("g-r1", "thread-r1", "respond", Date.UTC(2026, 8, 16)),
      row("g-r2", "thread-r2", "respond", Date.UTC(2026, 8, 17)),
      row("g-a1", "thread-a1", "archive", Date.UTC(2026, 8, 18)),
    ]);
    await writeJson(nodePath.join(data, "gate_ids.json"), { ids: ["v1-only"] });
    await writeJsonl(nodePath.join(data, "train.jsonl"), [
      row("tr-a", "thread-train", "archive", Date.UTC(2024, 1, 1)),
    ]);
    await buildGateV2({
      home,
      labeledPath: nodePath.join(data, "labeled.jsonl"),
      sampleSize: 2,
      repoRoot: null,
      seed: 1,
      sourceCommit: "b".repeat(40),
      trainPaths: [nodePath.join(data, "train.jsonl")],
      v1GatePath: nodePath.join(data, "gate_ids.json"),
    });
    const first = await confirmPending(home);
    const frozenBefore = await readFile(
      nodePath.join(data, "gate_v2_frozen.jsonl")
    );
    await writeJsonl(nodePath.join(data, "weekly.jsonl"), [
      row("w-r1", "thread-week", "respond", Date.UTC(2026, 10, 1)),
      row("w-a1", "thread-week", "archive", Date.UTC(2026, 10, 1)),
      row("g-r1", "thread-r1", "respond", Date.UTC(2026, 8, 16)),
    ]);
    const next = await appendGateV2Slice({
      home,
      labeledPath: nodePath.join(data, "weekly.jsonl"),
      repoRoot: null,
      sliceName: "week-2026-11-03",
      sourceCommit: "c".repeat(40),
      trainPaths: [nodePath.join(data, "train.jsonl")],
      v1GatePath: nodePath.join(data, "gate_ids.json"),
    });
    const frozenAfter = await readFile(
      nodePath.join(data, "gate_v2_frozen.jsonl")
    );
    expect(Buffer.compare(frozenBefore, frozenAfter)).toBe(0);
    expect(next.frozen.sha256).toBe(first.frozen.sha256);
    expect(next.sha256).not.toBe(first.sha256);
    expect(next.slices).toHaveLength(1);
    expect(next.ids).toContain("w-r1");
    expect(next.ids).toContain("g-r1");
  });

  it("labels a prospective slice after the gate is frozen", async () => {
    const home = await mkdtemp(nodePath.join(tmpdir(), "gate-v2-"));
    const data = nodePath.join(home, "data");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(data);
    await writeJsonl(nodePath.join(data, "labeled.jsonl"), [
      row("g-r1", "thread-r1", "respond", Date.UTC(2026, 8, 16)),
      row("g-r2", "thread-r2", "respond", Date.UTC(2026, 8, 17)),
      row("g-a1", "thread-a1", "archive", Date.UTC(2026, 8, 18)),
    ]);
    await writeJson(nodePath.join(data, "gate_ids.json"), { ids: ["v1-only"] });
    await writeJsonl(nodePath.join(data, "train.jsonl"), [
      row("tr-a", "thread-train", "archive", Date.UTC(2024, 1, 1)),
    ]);
    await buildGateV2({
      home,
      labeledPath: nodePath.join(data, "labeled.jsonl"),
      sampleSize: 2,
      repoRoot: null,
      seed: 1,
      sourceCommit: "b".repeat(40),
      trainPaths: [nodePath.join(data, "train.jsonl")],
      v1GatePath: nodePath.join(data, "gate_ids.json"),
    });
    const first = await confirmPending(home);
    await writeJsonl(nodePath.join(data, "weekly.jsonl"), [
      row("w-r1", "thread-week", "respond", Date.UTC(2026, 10, 1)),
      row("w-a1", "thread-week", "archive", Date.UTC(2026, 10, 1)),
    ]);
    await appendGateV2Slice({
      home,
      labeledPath: nodePath.join(data, "weekly.jsonl"),
      repoRoot: null,
      sliceName: "week-2026-11-03",
      sourceCommit: "c".repeat(40),
      trainPaths: [nodePath.join(data, "train.jsonl")],
      v1GatePath: nodePath.join(data, "gate_ids.json"),
    });
    const labeled = await applyHandLabels({
      home,
      labels: [{ id: "w-a1", label: "wait_for_gavin" }],
      repoRoot: null,
    });
    const slice = (
      await readFile(
        nodePath.join(data, "gate_v2_slices", "week-2026-11-03.jsonl"),
        "utf-8"
      )
    )
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            id: string;
            label: string;
            label_source: string;
          }
      );
    expect(labeled.pending).toBe(false);
    expect(labeled.frozen.sha256).toBe(first.frozen.sha256);
    expect(slice.find((entry) => entry.id === "w-a1")).toMatchObject({
      label: "wait_for_gavin",
      label_source: "hand",
    });
  });

  it("keeps filter-handled rows flagged and drops reply-slice threads that touch the stream gate", async () => {
    const home = await mkdtemp(nodePath.join(tmpdir(), "gate-v2-"));
    const data = nodePath.join(home, "data");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(data);
    await writeJsonl(nodePath.join(data, "labeled.jsonl"), [
      row("g-r1", "thread-r1", "respond", Date.UTC(2026, 8, 16)),
      row("g-r2", "thread-r2", "respond", Date.UTC(2026, 8, 17)),
      row("old-r", "thread-old", "respond", Date.UTC(2025, 1, 1)),
      row("old-sib", "thread-r1", "respond", Date.UTC(2025, 1, 2)),
      row(
        "g-f1",
        "thread-handled",
        "archive",
        Date.UTC(2026, 8, 22),
        "GitHub <gh@example.test>",
        { filter_handled: true }
      ),
    ]);
    await writeJson(nodePath.join(data, "gate_ids.json"), { ids: ["v1-only"] });
    await writeJsonl(nodePath.join(data, "train.jsonl"), [
      row("tr-a", "thread-train", "archive", Date.UTC(2024, 1, 1)),
    ]);
    await buildGateV2({
      home,
      labeledPath: nodePath.join(data, "labeled.jsonl"),
      repoRoot: null,
      sampleSize: 2,
      seed: 1,
      sourceCommit: "d".repeat(40),
      trainPaths: [nodePath.join(data, "train.jsonl")],
      v1GatePath: nodePath.join(data, "gate_ids.json"),
    });
    const pendingText = await readFile(
      nodePath.join(data, "gate_v2_pending.jsonl"),
      "utf-8"
    );
    const frozen = pendingText.includes('"label_source":"pending"')
      ? await confirmPending(home)
      : (JSON.parse(
          await readFile(nodePath.join(data, "gate_ids_v2.json"), "utf-8")
        ) as { ids: string[] });
    const { buildReplySlice } = await import("../src/gate-v2.ts");
    const slice = await buildReplySlice({
      home,
      labeledPath: nodePath.join(data, "labeled.jsonl"),
      repoRoot: null,
      trainPaths: [nodePath.join(data, "train.jsonl")],
      v1GatePath: nodePath.join(data, "gate_ids.json"),
    });
    expect(frozen.ids).toContain("g-f1");
    expect(slice.ids).toContain("old-r");
    expect(slice.ids).not.toContain("old-sib");
    expect(slice.ids).not.toContain("g-r1");
  });
});
