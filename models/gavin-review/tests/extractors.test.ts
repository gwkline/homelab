import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, test } from "vitest";

import {
  extractAdrsFromRepo,
  extractCommitsFromRepo,
  isSubstantiveCommit,
  parseAdrMarkdown,
  parseGitLogOutput,
} from "../scripts/extract-git.ts";
import {
  isSubstantiveReview,
  parseInlineComment,
  parseTopLevelReview,
} from "../scripts/extract-reviews.ts";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), "gavin-review-extract-"));
});

afterEach(() => {
  rmSync(tempDir, { force: true, recursive: true });
});

test("isSubstantiveReview filters trivial approvals and keeps concrete engineering feedback", () => {
  expect(isSubstantiveReview("LGTM")).toBe(false);
  expect(isSubstantiveReview("looks good to me!")).toBe(false);
  expect(isSubstantiveReview("One small request, otherwise LGTM")).toBe(false);
  expect(isSubstantiveReview("Commenting to clear from my review queue")).toBe(
    false
  );
  expect(isSubstantiveReview("LGTM, but can we test the fallback path?")).toBe(
    true
  );
  expect(isSubstantiveReview("too short")).toBe(false);
  expect(
    isSubstantiveReview(
      "Use Schema.TaggedError here instead of swallowing the exception and returning an empty object."
    )
  ).toBe(true);
});

test("parseInlineComment keeps author comments with diff hunks and skips bots and other authors", () => {
  const valid = parseInlineComment("gwkline/homelab", "gwkline", {
    body: "Keep this NetworkPolicy default-deny and only open egress to the Postgres service port.",
    created_at: "2026-11-10T12:00:00Z",
    diff_hunk: "@@ -1,3 +1,5 @@\n+egress:\n+  - {}",
    html_url: "https://github.com/gwkline/homelab/pull/42#discussion_r1",
    id: 1,
    path: "deploy/app/networkpolicy.yaml",
    user: { login: "gwkline" },
  });
  expect(valid).toBeDefined();
  expect(valid?.channel).toBe("review");
  expect(valid?.kind).toBe("inline_comment");
  expect(valid?.file_path).toBe("deploy/app/networkpolicy.yaml");

  expect(
    parseInlineComment("gwkline/homelab", "gwkline", {
      body: "Automated lint summary with lots of text that should never enter Gavin's corpus.",
      diff_hunk: "@@ -1,1 +1,1 @@",
      path: "src/index.ts",
      user: { login: "github-actions[bot]" },
    })
  ).toBeUndefined();

  expect(
    parseInlineComment("gwkline/homelab", "gwkline", {
      body: "Looks good to me!",
      diff_hunk: "@@ -1,1 +1,1 @@",
      path: "src/index.ts",
      user: { login: "gwkline" },
    })
  ).toBeUndefined();
});

test("parseTopLevelReview formats PR title and body as review context", () => {
  const record = parseTopLevelReview(
    "gwkline/homelab",
    "gwkline",
    {
      body: "Adds an offline classifier without an eval fixture.",
      number: 99,
      title: "Add email triage classifier",
    },
    {
      body: "Add a frozen holdout fixture and baseline score before merging so future retrains have a gate.",
      html_url:
        "https://github.com/gwkline/homelab/pull/99#pullrequestreview-7",
      id: 7,
      state: "CHANGES_REQUESTED",
      submitted_at: "2026-11-12T15:30:00Z",
      user: { login: "gwkline" },
    }
  );
  expect(record).toBeDefined();
  expect(record?.kind).toBe("pr_review");
  expect(record?.state).toBe("CHANGES_REQUESTED");
  expect(record?.context).toContain("PR #99: Add email triage classifier");
});

test("PR conversations use the comment timestamp and a distinct source ID", () => {
  const pr = { body: "Adds a cache.", number: 7, title: "Cache reads" };
  const parse = (login: string, body: string) =>
    parseTopLevelReview(
      "org/repo",
      "author",
      pr,
      {
        body,
        created_at: "2024-04-01T00:00:00Z",
        id: 42,
        user: { login },
      },
      "pr_conversation"
    );
  const feedback = "How do we invalidate this cache on writes?";
  expect(parse("author", feedback)).toMatchObject({
    body: feedback,
    context: "PR #7: Cache reads\n\nAdds a cache.",
    created_at: "2024-04-01T00:00:00Z",
    kind: "pr_conversation",
    source_id: "org/repo#pull-7-conversation-42",
  });
  expect(parse("author", "LGTM")).toBeUndefined();
  expect(parse("other", feedback)).toBeUndefined();
  expect(parse("ci[bot]", feedback)).toBeUndefined();
});

test("parseAdrMarkdown extracts title, context, and decisions from homelab ADR format", () => {
  const md = [
    "# ADR-099: Local MLX model boundary",
    "",
    "**Status:** Accepted. **Deciders:** Gavin Kline",
    "",
    "## Context",
    "",
    "The repository is public, while personal model training data contains private account history.",
    "",
    "## Decisions",
    "",
    "Raw corpora, holdouts, checkpoints, and merged weights live exclusively under $GAVIN_REVIEW_LOCAL outside the repo, with defense-in-depth .gitignore entries and a pre-train leak check.",
  ].join("\n");

  const adr = parseAdrMarkdown("homelab", "docs/adr/adr-099.md", md);
  expect(adr).toBeDefined();
  expect(adr?.title).toBe("ADR-099: Local MLX model boundary");
  expect(adr?.source_id).toBe("homelab:docs/adr/adr-099.md");
  expect(adr?.context).toContain("repository is public");
  expect(adr?.decisions).toContain("$GAVIN_REVIEW_LOCAL");
});

test("extractAdrsFromRepo reads sorted markdown files and skips README", () => {
  const adrDir = path.join(tempDir, "docs/adr");
  mkdirSync(adrDir, { recursive: true });
  writeFileSync(path.join(adrDir, "README.md"), "# Index\n");
  writeFileSync(
    path.join(adrDir, "adr-002.md"),
    [
      "# ADR-002: Second",
      "",
      "## Context",
      "Context for second ADR.",
      "",
      "## Decisions",
      "We enforce explicit Effect v4 tagged errors at all I/O boundaries so callers handle failures without catching unknown exceptions.",
    ].join("\n")
  );
  writeFileSync(
    path.join(adrDir, "adr-001.md"),
    [
      "# ADR-001: First",
      "",
      "## Context",
      "Context for first ADR.",
      "",
      "## Decisions",
      "All cluster state changes go through git and the deployer rather than imperative kubectl apply calls from laptops.",
    ].join("\n")
  );

  return Effect.runPromise(
    Effect.gen(function* verifyAdrs() {
      const adrs = yield* extractAdrsFromRepo(tempDir, "homelab");
      expect(adrs.map((item) => item.file_path)).toEqual([
        "docs/adr/adr-001.md",
        "docs/adr/adr-002.md",
      ]);
    }).pipe(Effect.provide(NodeServices.layer))
  );
});

test("isSubstantiveCommit and extractCommitsFromRepo extract real git commit rationales", () => {
  expect(
    isSubstantiveCommit("Merge pull request #10", "Long body text here")
  ).toBe(false);
  expect(
    isSubstantiveCommit(
      "chore(deps): bump vitest",
      "Routine dependency update."
    )
  ).toBe(false);
  expect(
    isSubstantiveCommit(
      "Enforce leak-check before training",
      "Prevent holdout rows from entering the training split after corpus rebuilds."
    )
  ).toBe(true);

  const repoDir = path.join(tempDir, "sample-repo");
  mkdirSync(repoDir, { recursive: true });
  const git = (args: string[]) => {
    const res = spawnSync("git", ["-C", repoDir, ...args], {
      encoding: "utf-8",
      env: {
        ...process.env,
        GIT_AUTHOR_EMAIL: "gavin@example.com",
        GIT_AUTHOR_NAME: "Gavin Kline",
        GIT_COMMITTER_EMAIL: "gavin@example.com",
        GIT_COMMITTER_NAME: "Gavin Kline",
      },
    });
    expect(res.status, res.stderr).toBe(0);
  };

  git(["init"]);
  writeFileSync(path.join(repoDir, "policy.yaml"), "kind: NetworkPolicy\n");
  git(["add", "policy.yaml"]);
  git([
    "commit",
    "-m",
    "Tighten workload egress policy",
    "-m",
    "Default-deny egress prevents unreviewed containers from reaching cluster metadata or external hosts.",
  ]);
  writeFileSync(path.join(repoDir, "notes.txt"), "short\n");
  git(["add", "notes.txt"]);
  git(["commit", "-m", "Quick typo fix"]);

  return Effect.runPromise(
    Effect.gen(function* verifyCommits() {
      const commits = yield* extractCommitsFromRepo(
        repoDir,
        "sample-repo",
        ["Gavin"],
        10
      );
      expect(commits).toHaveLength(1);
      expect(commits[0]?.subject).toBe("Tighten workload egress policy");
      expect(commits[0]?.body).toContain("Default-deny egress");
      expect(commits[0]?.diff_excerpt).toContain("policy.yaml");

      const parsedEmpty = parseGitLogOutput("sample-repo", "");
      expect(parsedEmpty).toEqual([]);
    })
  );
});
