import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { afterEach, beforeEach, expect, test } from "vitest";

import { buildCorpus, STANDING_TASTE_PROBES } from "../scripts/build-corpus.ts";
import { formatJsonl, parseJsonl } from "../scripts/corpus-io.ts";
import { auditCorpus, checkSplits } from "../scripts/leak-check.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "gavin-review-pipeline-"));
  mkdirSync(path.join(root, "corpus"), { recursive: true });
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

const writeFixtureCorpus = (count = 12) => {
  const reviews = Array.from({ length: count }, (_, idx) => ({
    body: `Review comment #${idx}: enforce strict typed errors and keep RBAC least-privilege for module-${idx}.`,
    channel: "review",
    context: `@@ -1,2 +1,4 @@\n+export const handler${idx} = () => {};`,
    created_at: "2026-11-15T10:00:00Z",
    file_path: `packages/api/src/handler-${idx}.ts`,
    kind: "inline_comment",
    pr_title: "",
    repo: "gwkline/homelab",
    source_id: `https://github.com/gwkline/homelab/pull/${idx + 1}#discussion_r${idx + 1}`,
    state: "COMMENTED",
  }));

  // Add one exact duplicate to verify deduplication.
  const [firstReview] = reviews;
  if (firstReview) {
    reviews.push({
      ...firstReview,
      source_id: "https://github.com/gwkline/homelab/pull/999#discussion_r999",
    });
  }

  const adrs = Array.from({ length: 4 }, (_, idx) => ({
    channel: "adr",
    context: `Context for ADR ${idx}: designing a safe local workflow boundary.`,
    decisions: `Decision ${idx}: keep raw training data outside the public repository and verify holdout sha256 before every training run.`,
    file_path: `docs/adr/adr-00${idx + 1}.md`,
    repo: "homelab",
    source_id: `homelab:docs/adr/adr-00${idx + 1}.md`,
    status: "Accepted",
    title: `ADR-00${idx + 1}: Architecture boundary ${idx}`,
  }));

  writeFileSync(
    path.join(root, "corpus/reviews_raw.jsonl"),
    `${reviews.map((row) => JSON.stringify(row)).join("\n")}\n`
  );
  writeFileSync(
    path.join(root, "corpus/adr_raw.jsonl"),
    `${adrs.map((row) => JSON.stringify(row)).join("\n")}\n`
  );
};

const readJsonFile = (filePath: string): unknown =>
  JSON.parse(readFileSync(filePath, "utf-8"));

const readJsonlFile = (filePath: string): unknown[] =>
  readFileSync(filePath, "utf-8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);

const appendJsonlRow = (filePath: string, row: object) => {
  const existing = readFileSync(filePath, "utf-8");
  writeFileSync(filePath, `${existing}${JSON.stringify(row)}\n`);
};

test("buildCorpus deduplicates, emits two unconditional variants, freezes holdout, and passes leak-check", () => {
  writeFixtureCorpus(12);

  return Effect.runPromise(
    Effect.gen(function* runPipeline() {
      const stats1 = yield* buildCorpus(root);

      expect(stats1.dropped_duplicates).toBe(1);
      expect(stats1.holdout_frozen_reused).toBe(false);
      expect(stats1.holdout_examples).toBeGreaterThan(
        STANDING_TASTE_PROBES.length
      );
      expect(stats1.train_examples).toBe(stats1.train_items * 2);
      expect(stats1.valid_examples).toBe(stats1.valid_items * 2);

      // Verify two-variant unconditional format (system + no-system).
      const trainLines = readJsonlFile(path.join(root, "data/train.jsonl")) as {
        messages: { role: string }[];
      }[];
      expect(trainLines.length).toBe(stats1.train_examples);
      expect(trainLines[0]?.messages.map((m) => m.role)).toEqual([
        "system",
        "user",
        "assistant",
      ]);
      expect(trainLines[1]?.messages.map((m) => m.role)).toEqual([
        "user",
        "assistant",
      ]);

      // Leak check must pass on the built splits.
      const code = yield* auditCorpus(root);
      expect(code).toBe(0);
      const report = readJsonFile(path.join(root, "evals/leak-check.json")) as {
        overall: string;
      };
      expect(report.overall).toBe("PASS");

      // Rebuilding preserves the frozen holdout byte-for-byte.
      const holdoutBefore = readFileSync(
        path.join(root, "evals/holdout.jsonl"),
        "utf-8"
      );
      const stats2 = yield* buildCorpus(root);
      expect(stats2.holdout_frozen_reused).toBe(true);
      expect(stats2.holdout_sha256).toBe(stats1.holdout_sha256);
      expect(
        readFileSync(path.join(root, "evals/holdout.jsonl"), "utf-8")
      ).toBe(holdoutBefore);
    }).pipe(Effect.provide(NodeServices.layer))
  );
});

test("leak-check fails when a holdout assistant response or sha256 is tampered with", () => {
  writeFixtureCorpus(10);

  return Effect.runPromise(
    Effect.gen(function* runLeakFailure() {
      yield* buildCorpus(root);

      // Inject a holdout real response into train.jsonl.
      const holdoutRows = readJsonlFile(
        path.join(root, "evals/holdout.jsonl")
      ) as { real: string | null; source_id?: string }[];
      const leaked = holdoutRows.find((row) => row.real !== null);
      expect(leaked).toBeDefined();

      appendJsonlRow(path.join(root, "data/train.jsonl"), {
        messages: [
          {
            content: `Prompt mentioning ${leaked?.source_id ?? ""}`,
            role: "user",
          },
          { content: leaked?.real ?? "", role: "assistant" },
        ],
      });

      const code = yield* auditCorpus(root);
      expect(code).toBe(1);

      const report = readJsonFile(path.join(root, "evals/leak-check.json")) as {
        checks: {
          assistant_twin: { hits: number; pass: boolean };
          source_id_twin: { hits: number; pass: boolean };
        };
        overall: string;
      };
      expect(report.overall).toBe("FAIL");
      expect(report.checks.assistant_twin.pass).toBe(false);
      expect(report.checks.assistant_twin.hits).toBeGreaterThanOrEqual(1);
      expect(report.checks.source_id_twin.pass).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer))
  );
});

test("checkSplits detects multiline quotes of held-out responses", () => {
  const result = checkSplits(
    [
      {
        channel: "review",
        prompt: "Review PR #1",
        real: "First paragraph of the review.\n\nSecond paragraph explaining the RBAC risk.",
        source_id: "https://github.com/gwkline/homelab/pull/1#r1",
      },
    ],
    [
      {
        messages: [
          {
            content:
              "PR description quotes:\nFirst paragraph of the review.\n\nSecond paragraph explaining the RBAC risk.",
            role: "user",
          },
          { content: "Unrelated follow-up answer.", role: "assistant" },
        ],
      },
    ],
    []
  );

  expect(result.context_prefix_twin.pass).toBe(false);
  expect(result.context_prefix_twin.hits).toBe(1);
});

test("parseJsonl preserves Unicode line separators inside JSON strings", () => {
  const rowSchema = Schema.Struct({ body: Schema.String });
  const textWithSeparators = "first\u2028second\u2029third";
  const serialized = formatJsonl([{ body: textWithSeparators }]);

  return Effect.runPromise(
    Effect.gen(function* runUnicodeJsonl() {
      const parsed = yield* parseJsonl(rowSchema, serialized, "test.jsonl");
      expect(parsed).toEqual([{ body: textWithSeparators }]);
    })
  );
});

test("buildCorpus rejects corpus with fewer than 2 trainable items and leak-check rejects empty valid split", () => {
  writeFileSync(
    path.join(root, "corpus/reviews_raw.jsonl"),
    `${JSON.stringify({
      body: "Single review item that cannot fill both train and valid splits cleanly.",
      channel: "review",
      context: "@@ -1 +1 @@\n+const x = 1;",
      created_at: "2026-11-15T10:00:00Z",
      file_path: "src/x.ts",
      kind: "inline_comment",
      pr_title: "",
      repo: "gwkline/homelab",
      source_id: "https://github.com/gwkline/homelab/pull/1#discussion_r1",
      state: "COMMENTED",
    })}\n`
  );

  return Effect.runPromise(
    Effect.gen(function* runEmptySplitCheck() {
      const err = yield* Effect.flip(buildCorpus(root));
      expect(err._tag).toBe("EmptyCorpusError");

      // Also verify auditCorpus fails if valid.jsonl is emptied.
      writeFileSync(
        path.join(root, "data/train.jsonl"),
        formatJsonl([
          {
            messages: [
              { content: "Prompt", role: "user" },
              { content: "Response", role: "assistant" },
            ],
          },
        ])
      );
      writeFileSync(path.join(root, "data/valid.jsonl"), "");

      const code = yield* auditCorpus(root);
      expect(code).toBe(1);
      const report = readJsonFile(path.join(root, "evals/leak-check.json")) as {
        checks: { non_empty_splits: { pass: boolean } };
        overall: string;
      };
      expect(report.overall).toBe("FAIL");
      expect(report.checks.non_empty_splits.pass).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer))
  );
});
