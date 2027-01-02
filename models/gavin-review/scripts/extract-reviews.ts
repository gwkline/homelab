import { spawnSync } from "node:child_process";
import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Config, Console, Data, Effect, FileSystem } from "effect";
import { Command } from "effect/cli";

import {
  corpusRoot,
  formatJsonl,
  isEntrypoint,
  normalize,
  strip,
  truncateChars,
} from "./corpus-io.ts";

export interface ReviewRecord {
  readonly body: string;
  readonly channel: "review";
  readonly context: string;
  readonly created_at: string;
  readonly file_path: string;
  readonly kind: "inline_comment" | "pr_review" | "pr_conversation";
  readonly pr_title: string;
  readonly repo: string;
  readonly source_id: string;
  readonly state: string;
}

export interface PrSummary {
  readonly body: string;
  readonly number: number;
  readonly title: string;
}

const DEFAULT_REPOS = "gwkline/homelab,gwkline/personal-site";
const DEFAULT_AUTHOR = "gwkline";
const MIN_BODY_CHARS = 25;
const MAX_DIFF_CHARS = 1800;
const MAX_BODY_CHARS = 2400;

const TRIVIAL_APPROVAL_RE =
  /^(?:lgtm|looks good(?: to me)?|ship it|approved|nice(?: work| catch|!)??|thanks(?:!)?|thank you(?:!)?|\+1|👍|✅|🚀)[\s.!]*$/iu;

const REVIEW_ADMIN_RE =
  /^(?:commenting to clear (?:this )?from (?:my |the )?(?:pr )?(?:review )?queue|(?:one|two|a few|few) (?:small |minor )?(?:requests?|nits?|comments?|questions?)[,.! ]+(?:(?:but |otherwise )+)?lgtm)[\s.!]*$/iu;

const BOT_LOGIN_RE = /\[bot\]$|^dependabot|^renovate|^github-actions/iu;

class GhCommandError extends Data.TaggedError("GhCommandError")<{
  message: string;
}> {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringField = (obj: Record<string, unknown>, key: string) => {
  const value = obj[key];
  return typeof value === "string" ? value : "";
};

const loginOf = (obj: Record<string, unknown>) => {
  const { user } = obj;
  if (!isRecord(user)) {
    return "";
  }
  return stringField(user, "login");
};

export const isSubstantiveReview = (body: string) => {
  const cleaned = normalize(body);
  if ([...cleaned].length < MIN_BODY_CHARS) {
    return false;
  }
  if (TRIVIAL_APPROVAL_RE.test(cleaned) || REVIEW_ADMIN_RE.test(cleaned)) {
    return false;
  }
  return true;
};

export const parseInlineComment = (
  repo: string,
  author: string,
  raw: unknown
): ReviewRecord | undefined => {
  if (!isRecord(raw)) {
    return undefined;
  }
  const login = loginOf(raw);
  if (
    BOT_LOGIN_RE.test(login) ||
    login.toLowerCase() !== author.toLowerCase()
  ) {
    return undefined;
  }
  const body = strip(stringField(raw, "body"));
  if (!isSubstantiveReview(body)) {
    return undefined;
  }
  const filePath = strip(stringField(raw, "path"));
  const diffHunk = strip(stringField(raw, "diff_hunk"));
  if (!filePath || !diffHunk) {
    return undefined;
  }
  const sourceId =
    strip(stringField(raw, "html_url")) ||
    `${repo}#comment-${String(raw["id"] ?? "")}`;
  return {
    body: truncateChars(body, MAX_BODY_CHARS),
    channel: "review",
    context: truncateChars(diffHunk, MAX_DIFF_CHARS),
    created_at: strip(stringField(raw, "created_at")),
    file_path: filePath,
    kind: "inline_comment",
    pr_title: "",
    repo,
    source_id: sourceId,
    state: "COMMENTED",
  };
};

export const parseTopLevelReview = (
  repo: string,
  author: string,
  pr: PrSummary,
  raw: unknown,
  kind: "pr_review" | "pr_conversation" = "pr_review"
): ReviewRecord | undefined => {
  if (!isRecord(raw)) {
    return undefined;
  }
  const login = loginOf(raw);
  if (
    BOT_LOGIN_RE.test(login) ||
    login.toLowerCase() !== author.toLowerCase()
  ) {
    return undefined;
  }
  const body = strip(stringField(raw, "body"));
  if (!isSubstantiveReview(body)) {
    return undefined;
  }
  const sourceId =
    strip(stringField(raw, "html_url")) ||
    `${repo}#pull-${pr.number}-${kind === "pr_review" ? "review" : "conversation"}-${String(raw["id"] ?? "")}`;
  const contextParts = [
    `PR #${pr.number}: ${strip(pr.title)}`,
    ...(strip(pr.body) ? [strip(pr.body)] : []),
  ];
  return {
    body: truncateChars(body, MAX_BODY_CHARS),
    channel: "review",
    context: truncateChars(contextParts.join("\n\n"), MAX_DIFF_CHARS),
    created_at: strip(
      stringField(raw, kind === "pr_review" ? "submitted_at" : "created_at")
    ),
    file_path: "",
    kind,
    pr_title: strip(pr.title),
    repo,
    source_id: sourceId,
    state: strip(stringField(raw, "state")) || "COMMENTED",
  };
};

const parseGhPages = (stdout: string): unknown[] => {
  const parsed: unknown = JSON.parse(stdout || "[]");
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.flatMap((page: unknown) =>
    Array.isArray(page) ? page : [page]
  );
};

const runGhJson = (endpoint: string, paginate = true) =>
  Effect.try({
    catch: (error) =>
      new GhCommandError({
        message: `gh api ${endpoint} failed: ${String(error)}`,
      }),
    try: () => {
      const result = spawnSync(
        "gh",
        ["api", ...(paginate ? ["--paginate", "--slurp"] : []), endpoint],
        {
          encoding: "utf-8",
          maxBuffer: 64 * 1024 * 1024,
        }
      );
      if (result.status !== 0) {
        throw new Error(
          result.stderr.trim() || `exit code ${String(result.status)}`
        );
      }
      return parseGhPages(result.stdout);
    },
  });

export const extractReviewsForRepo = Effect.fnUntraced(
  function* extractReviewsForRepo(
    repo: string,
    author: string,
    maxPrs: number
  ) {
    const records: ReviewRecord[] = [];
    // Slurping a large repository's history can exceed the gh output buffer.
    for (let page = 1; ; page += 1) {
      const comments = yield* runGhJson(
        `repos/${repo}/pulls/comments?per_page=100&page=${page}`,
        false
      );
      for (const item of comments) {
        const parsed = parseInlineComment(repo, author, item);
        if (parsed) {
          records.push(parsed);
        }
      }
      if (comments.length < 100) {
        break;
      }
    }

    const pulls: PrSummary[] = [];
    for (let page = 1; pulls.length < maxPrs; page += 1) {
      const items = yield* runGhJson(
        `repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=100&page=${page}`,
        false
      );
      for (const item of items) {
        if (pulls.length >= maxPrs) {
          break;
        }
        if (!isRecord(item) || typeof item["number"] !== "number") {
          continue;
        }
        pulls.push({
          body: stringField(item, "body"),
          number: item["number"],
          title: stringField(item, "title"),
        });
      }
      if (items.length < 100) {
        break;
      }
    }

    for (const pr of pulls) {
      // GitHub exposes PR discussions through the issue comments endpoint.
      const conversation = yield* runGhJson(
        `repos/${repo}/issues/${pr.number}/comments?per_page=100`
      );
      for (const item of conversation) {
        const parsed = parseTopLevelReview(
          repo,
          author,
          pr,
          item,
          "pr_conversation"
        );
        if (parsed) {
          records.push(parsed);
        }
      }
      const reviewsRaw = yield* runGhJson(
        `repos/${repo}/pulls/${pr.number}/reviews?per_page=100`
      );
      for (const item of reviewsRaw) {
        const parsed = parseTopLevelReview(repo, author, pr, item);
        if (parsed) {
          records.push(parsed);
        }
      }
    }

    return records;
  }
);

const extractAllReviews = Effect.fnUntraced(function* extractAllReviews() {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* corpusRoot;
  const reposRaw = yield* Config.String("GAVIN_REVIEW_REPOS").pipe(
    Config.withDefault(DEFAULT_REPOS)
  );
  const author = yield* Config.String("GAVIN_REVIEW_AUTHOR").pipe(
    Config.withDefault(DEFAULT_AUTHOR)
  );
  const maxPrs = yield* Config.Int("GAVIN_REVIEW_MAX_PRS").pipe(
    Config.withDefault(100)
  );
  const repos = reposRaw
    .split(",")
    .map((entry) => strip(entry))
    .filter(Boolean);

  const all: ReviewRecord[] = [];
  for (const repo of repos) {
    const repoRecords = yield* extractReviewsForRepo(repo, author, maxPrs);
    all.push(...repoRecords);
  }

  const outPath = path.join(root, "corpus", "reviews_raw.jsonl");
  yield* fs.makeDirectory(path.dirname(outPath), { recursive: true });
  yield* fs.writeFileString(outPath, formatJsonl(all));
  yield* Console.log(
    `wrote ${all.length} review records from ${repos.length} repo(s) to ${outPath}`
  );
});

if (isEntrypoint(process.argv[1], import.meta.filename)) {
  const command = Command.make("extract-reviews", {}, () =>
    extractAllReviews()
  ).pipe(
    Command.withDescription(
      "Extract Gavin's GitHub PR inline comments, conversations and top-level reviews via gh."
    )
  );
  NodeRuntime.runMain(
    Command.run(command, { version: "1.0.0" }).pipe(
      Effect.provide(NodeServices.layer)
    )
  );
}
