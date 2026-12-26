import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Config, Console, Data, Effect, FileSystem } from "effect";
import { Command } from "effect/cli";

import {
  corpusRoot,
  formatJsonl,
  isEntrypoint,
  normalize,
  readText,
  strip,
  truncateChars,
} from "./corpus-io.ts";

export interface AdrRecord {
  readonly channel: "adr";
  readonly context: string;
  readonly decisions: string;
  readonly file_path: string;
  readonly repo: string;
  readonly source_id: string;
  readonly status: string;
  readonly title: string;
}

export interface CommitRecord {
  readonly body: string;
  readonly channel: "commit";
  readonly committed_at: string;
  readonly diff_excerpt: string;
  readonly repo: string;
  readonly sha: string;
  readonly source_id: string;
  readonly subject: string;
}

const DEFAULT_AUTHORS = "Gavin,gwkline";
const MIN_ADR_DECISIONS_CHARS = 80;
const MIN_COMMIT_BODY_CHARS = 30;
const MAX_CONTEXT_CHARS = 1800;
const MAX_DECISIONS_CHARS = 2600;
const MAX_DIFF_CHARS = 1600;
const MAX_COMMIT_BODY_CHARS = 2000;

const MERGE_SUBJECT_RE = /^merge (?:pull request|branch|remote-tracking)/iu;
const TRIVIAL_SUBJECT_RE =
  /^(?:chore\(deps\)|build\(deps\)|bump |update lockfile|wip\b)/iu;
const ADR_HEADING_RE = /^#\s+(?<title>.+)$/mu;
const STATUS_LINE_RE = /^\*\*Status:\*\*\s*(?<status>.+)$/mu;
const SECTION_SPLIT_RE = /^##\s+(?<heading>.+)$/gmu;

class GitCommandError extends Data.TaggedError("GitCommandError")<{
  message: string;
}> {}

const parseMarkdownSections = (normalized: string) => {
  const headings: { readonly heading: string; readonly index: number }[] = [];
  for (const match of normalized.matchAll(SECTION_SPLIT_RE)) {
    const heading = match.groups?.["heading"];
    if (match.index !== undefined && heading) {
      headings.push({ heading: strip(heading), index: match.index });
    }
  }

  const sections = new Map<string, string>();
  for (let i = 0; i < headings.length; i += 1) {
    const current = headings[i];
    if (!current) {
      continue;
    }
    const next = headings[i + 1];
    const start = normalized.indexOf("\n", current.index);
    if (start === -1) {
      continue;
    }
    const end = next ? next.index : normalized.length;
    sections.set(
      current.heading.toLowerCase(),
      strip(normalized.slice(start + 1, end))
    );
  }
  return sections;
};

export const parseAdrMarkdown = (
  repo: string,
  relativePath: string,
  markdown: string
): AdrRecord | undefined => {
  const normalized = markdown.replaceAll(/\r\n?/gu, "\n");
  const rawTitle = ADR_HEADING_RE.exec(normalized)?.groups?.["title"];
  if (!rawTitle) {
    return undefined;
  }
  const title = strip(rawTitle);
  const status = strip(
    STATUS_LINE_RE.exec(normalized)?.groups?.["status"] ?? ""
  );
  const sections = parseMarkdownSections(normalized);

  const context =
    sections.get("context") ??
    sections.get("problem") ??
    sections.get("background") ??
    "";

  const decisionParts = [...sections.entries()]
    .filter(([key]) =>
      ["decision", "consequence", "trade", "rationale"].some((term) =>
        key.includes(term)
      )
    )
    .map(([, value]) => value);
  const decisions = strip(decisionParts.join("\n\n"));

  if (!context || [...normalize(decisions)].length < MIN_ADR_DECISIONS_CHARS) {
    return undefined;
  }

  return {
    channel: "adr",
    context: truncateChars(context, MAX_CONTEXT_CHARS),
    decisions: truncateChars(decisions, MAX_DECISIONS_CHARS),
    file_path: relativePath,
    repo,
    source_id: `${repo}:${relativePath}`,
    status,
    title,
  };
};

export const isSubstantiveCommit = (subject: string, body: string) => {
  const cleanSubject = strip(subject);
  const cleanBody = normalize(body);
  if (
    !cleanSubject ||
    MERGE_SUBJECT_RE.test(cleanSubject) ||
    TRIVIAL_SUBJECT_RE.test(cleanSubject)
  ) {
    return false;
  }
  return [...cleanBody].length >= MIN_COMMIT_BODY_CHARS;
};

const RECORD_SEP = "\u001E";
const FIELD_SEP = "\u001F";

export const parseGitLogOutput = (
  repo: string,
  raw: string
): CommitRecord[] => {
  const records: CommitRecord[] = [];
  for (const chunk of raw.split(RECORD_SEP)) {
    const trimmed = strip(chunk);
    if (!trimmed) {
      continue;
    }
    const parts = trimmed.split(FIELD_SEP);
    if (parts.length < 4) {
      continue;
    }
    const sha = strip(parts[0] ?? "");
    const committedAt = strip(parts[1] ?? "");
    const subject = strip(parts[2] ?? "");
    const rest = parts.slice(3).join(FIELD_SEP);
    const bodyEnd = rest.indexOf("\u001D");
    const body = strip(bodyEnd === -1 ? rest : rest.slice(0, bodyEnd));
    const diffExcerpt = strip(bodyEnd === -1 ? "" : rest.slice(bodyEnd + 1));

    if (!sha || !isSubstantiveCommit(subject, body)) {
      continue;
    }

    records.push({
      body: truncateChars(body, MAX_COMMIT_BODY_CHARS),
      channel: "commit",
      committed_at: committedAt,
      diff_excerpt: truncateChars(diffExcerpt, MAX_DIFF_CHARS),
      repo,
      sha,
      source_id: `${repo}@${sha.slice(0, 12)}`,
      subject,
    });
  }
  return records;
};

export const extractAdrsFromRepo = Effect.fnUntraced(
  function* extractAdrsFromRepo(repoDir: string, repoName: string) {
    const fs = yield* FileSystem.FileSystem;
    const records: AdrRecord[] = [];
    for (const relDir of ["docs/adr", "docs/adrs"]) {
      const fullDir = path.join(repoDir, relDir);
      if (!(yield* fs.exists(fullDir))) {
        continue;
      }
      const entries = (yield* fs.readDirectory(fullDir))
        .filter(
          (name) =>
            !name.startsWith(".") &&
            name.endsWith(".md") &&
            name.toLowerCase() !== "readme.md"
        )
        .toSorted();
      for (const name of entries) {
        const relativePath = `${relDir}/${name}`;
        const raw = yield* readText(path.join(fullDir, name));
        const parsed = parseAdrMarkdown(repoName, relativePath, raw);
        if (parsed) {
          records.push(parsed);
        }
      }
    }
    return records;
  }
);

export const extractCommitsFromRepo = (
  repoDir: string,
  repoName: string,
  authors: readonly string[],
  maxCommits: number
) =>
  Effect.try({
    catch: (error) =>
      new GitCommandError({
        message: `git log failed in ${repoDir}: ${String(error)}`,
      }),
    try: () => {
      const authorArgs = authors.flatMap((author) => [`--author=${author}`]);
      const format = `${RECORD_SEP}%H${FIELD_SEP}%aI${FIELD_SEP}%s${FIELD_SEP}%b\u001D`;
      const result = spawnSync(
        "git",
        [
          "-C",
          repoDir,
          "log",
          "--no-merges",
          `--max-count=${maxCommits}`,
          "--stat=120",
          `--format=${format}`,
          ...authorArgs,
        ],
        {
          encoding: "utf-8",
          maxBuffer: 32 * 1024 * 1024,
        }
      );
      if (result.status !== 0) {
        throw new Error(
          result.stderr.trim() || `exit code ${String(result.status)}`
        );
      }
      return parseGitLogOutput(repoName, result.stdout);
    },
  });

const defaultRepoDirs = () =>
  [
    path.join(os.homedir(), "git-dev", "homelab"),
    path.join(os.homedir(), "git-dev", "personal-site"),
  ].join(",");

const extractAllGit = Effect.fnUntraced(function* extractAllGit() {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* corpusRoot;
  const dirsRaw = yield* Config.String("GAVIN_REVIEW_REPO_DIRS").pipe(
    Config.withDefault(defaultRepoDirs())
  );
  const authorsRaw = yield* Config.String("GAVIN_REVIEW_GIT_AUTHORS").pipe(
    Config.withDefault(DEFAULT_AUTHORS)
  );
  const maxCommits = yield* Config.Int("GAVIN_REVIEW_MAX_COMMITS").pipe(
    Config.withDefault(300)
  );

  const repoDirs = dirsRaw
    .split(",")
    .map((entry) => strip(entry))
    .filter(Boolean);
  const authors = authorsRaw
    .split(",")
    .map((entry) => strip(entry))
    .filter(Boolean);

  const adrs: AdrRecord[] = [];
  const commits: CommitRecord[] = [];

  for (const repoDir of repoDirs) {
    if (!(yield* fs.exists(repoDir))) {
      yield* Console.warn(`skipping missing repo directory: ${repoDir}`);
      continue;
    }
    const repoName = path.basename(repoDir);
    const repoAdrs = yield* extractAdrsFromRepo(repoDir, repoName);
    adrs.push(...repoAdrs);
    const repoCommits = yield* extractCommitsFromRepo(
      repoDir,
      repoName,
      authors,
      maxCommits
    );
    commits.push(...repoCommits);
  }

  const corpusDir = path.join(root, "corpus");
  yield* fs.makeDirectory(corpusDir, { recursive: true });
  const adrPath = path.join(corpusDir, "adr_raw.jsonl");
  const commitPath = path.join(corpusDir, "commits_raw.jsonl");
  yield* fs.writeFileString(adrPath, formatJsonl(adrs));
  yield* fs.writeFileString(commitPath, formatJsonl(commits));
  yield* Console.log(`wrote ${adrs.length} ADR records to ${adrPath}`);
  yield* Console.log(`wrote ${commits.length} commit records to ${commitPath}`);
});

if (isEntrypoint(process.argv[1], import.meta.filename)) {
  const command = Command.make("extract-git", {}, () => extractAllGit()).pipe(
    Command.withDescription(
      "Extract ADRs and substantive commit rationale from local git checkouts."
    )
  );
  NodeRuntime.runMain(
    Command.run(command, { version: "1.0.0" }).pipe(
      Effect.provide(NodeServices.layer)
    )
  );
}
