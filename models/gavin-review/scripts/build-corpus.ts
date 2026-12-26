import { createHash } from "node:crypto";
import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect, FileSystem, Schema } from "effect";
import { Command } from "effect/cli";

import {
  corpusRoot,
  decodeText,
  formatJsonl,
  formatJsonPretty,
  isEntrypoint,
  normalize,
  parseJsonl,
  readOptionalJsonl,
  strip,
  truncateChars,
} from "./corpus-io.ts";

const GENERIC_SYSTEM = "You are a helpful assistant.";
const MAX_PROMPT_CHARS = 2200;
const MAX_REAL_CHARS = 2400;
const VALID_FRACTION = 0.15;
const HOLDOUT_CAPS = {
  adr: 10,
  commit: 15,
  review: 20,
} as const;

type Channel = keyof typeof HOLDOUT_CAPS;

const reviewRowSchema = Schema.Struct({
  body: Schema.String,
  channel: Schema.optionalKey(Schema.String),
  context: Schema.String,
  created_at: Schema.optionalKey(Schema.String),
  file_path: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  pr_title: Schema.optionalKey(Schema.String),
  repo: Schema.String,
  source_id: Schema.String,
  state: Schema.optionalKey(Schema.String),
});

const adrRowSchema = Schema.Struct({
  channel: Schema.optionalKey(Schema.String),
  context: Schema.String,
  decisions: Schema.String,
  file_path: Schema.String,
  repo: Schema.String,
  source_id: Schema.String,
  status: Schema.optionalKey(Schema.String),
  title: Schema.String,
});

const commitRowSchema = Schema.Struct({
  body: Schema.String,
  channel: Schema.optionalKey(Schema.String),
  committed_at: Schema.optionalKey(Schema.String),
  diff_excerpt: Schema.optionalKey(Schema.String),
  repo: Schema.String,
  sha: Schema.String,
  source_id: Schema.String,
  subject: Schema.String,
});

const holdoutRowSchema = Schema.Struct({
  channel: Schema.String,
  prompt: Schema.String,
  real: Schema.NullOr(Schema.String),
  source_id: Schema.optionalKey(Schema.String),
});

export interface CorpusItem {
  readonly channel: Channel;
  readonly prompt: string;
  readonly real: string;
  readonly source_id: string;
}

export interface HoldoutEntry {
  readonly channel: string;
  readonly prompt: string;
  readonly real: string | null;
  readonly source_id?: string;
}

export interface ChatExample {
  readonly messages: readonly {
    readonly content: string;
    readonly role: "assistant" | "system" | "user";
  }[];
}

class EmptyCorpusError extends Data.TaggedError("EmptyCorpusError")<{
  message: string;
}> {}

// Deterministic hash-based ordering so rebuilds with identical inputs produce
// byte-identical splits without mutating global RNG state.
const stableScore = (seed: string, key: string) =>
  createHash("sha256").update(`${seed}:${key}`).digest("hex");

const stableVariantIndex = (key: string, count: number) =>
  Number.parseInt(stableScore("variant", key).slice(0, 8), 16) % count;

const formatReviewPrompt = (
  row: typeof reviewRowSchema.Type,
  variant: number
) => {
  const header = row.file_path
    ? `File: ${row.file_path} (${row.repo})`
    : `PR: ${row.pr_title || row.repo}`;
  const templates = [
    `Review this diff and leave a concise engineering review comment.\n\n${header}\n\n\`\`\`diff\n${row.context}\n\`\`\``,
    `Give a direct code review on the following change in ${row.repo}.\n\n${header}\n\n${row.context}`,
    `What feedback would you leave on this pull request change?\n\n${header}\n\n${row.context}`,
  ];
  return truncateChars(
    templates[variant % templates.length] ?? "",
    MAX_PROMPT_CHARS
  );
};

const formatAdrPrompt = (row: typeof adrRowSchema.Type, variant: number) => {
  const templates = [
    `Write the Decisions section for this Architecture Decision Record.\n\nTitle: ${row.title}\n\nContext:\n${row.context}`,
    `Given the following engineering context in ${row.repo}, state the architecture decisions and tradeoffs.\n\n${row.title}\n\n${row.context}`,
    `Draft the technical decision rationale for "${row.title}".\n\nContext:\n${row.context}`,
  ];
  return truncateChars(
    templates[variant % templates.length] ?? "",
    MAX_PROMPT_CHARS
  );
};

const formatCommitPrompt = (
  row: typeof commitRowSchema.Type,
  variant: number
) => {
  const diffBlock = row.diff_excerpt
    ? `\n\nChanged files:\n${row.diff_excerpt}`
    : "";
  const templates = [
    `Write the commit rationale body for this change in ${row.repo}.\n\nSubject: ${row.subject}${diffBlock}`,
    `Explain why this commit was made and any operational constraints.\n\n${row.subject}${diffBlock}`,
    `Summarize the engineering reasoning behind "${row.subject}" (${row.repo}).${diffBlock}`,
  ];
  return truncateChars(
    templates[variant % templates.length] ?? "",
    MAX_PROMPT_CHARS
  );
};

export const STANDING_TASTE_PROBES: readonly HoldoutEntry[] = [
  {
    channel: "review",
    prompt:
      "Review this TypeScript snippet using Effect v4:\n\n```ts\nexport const loadConfig = async (path: string) => {\n  try {\n    return JSON.parse(fs.readFileSync(path, 'utf8')) as any;\n  } catch {\n    return {};\n  }\n};\n```",
    real: null,
    source_id: "probe:effect-typed-errors",
  },
  {
    channel: "review",
    prompt:
      "Review this Kubernetes manifest excerpt for a new internal workload:\n\n```yaml\nsecurityContext:\n  runAsUser: 0\n  allowPrivilegeEscalation: true\n```",
    real: null,
    source_id: "probe:k8s-security-context",
  },
  {
    channel: "adr",
    prompt:
      "Draft the Decisions section for an ADR proposing a new local ML model pipeline in a public homelab repository where training data comes from private accounts.",
    real: null,
    source_id: "probe:privacy-boundary-adr",
  },
  {
    channel: "review",
    prompt:
      "A PR introduces a new LLM prompt classifier with no offline eval fixture, no baseline score, and a single happy-path unit test. Leave a concise review comment.",
    real: null,
    source_id: "probe:eval-discipline",
  },
];

export const emitTwoVariants = (item: CorpusItem): readonly ChatExample[] => [
  {
    messages: [
      { content: GENERIC_SYSTEM, role: "system" },
      { content: item.prompt, role: "user" },
      { content: item.real, role: "assistant" },
    ],
  },
  {
    messages: [
      { content: item.prompt, role: "user" },
      { content: item.real, role: "assistant" },
    ],
  },
];

const dedupeItems = (items: readonly CorpusItem[]) => {
  const seenReal = new Set<string>();
  const seenSource = new Set<string>();
  const kept: CorpusItem[] = [];
  let droppedDuplicates = 0;

  for (const item of items) {
    const normalizedReal = normalize(item.real);
    if (
      !normalizedReal ||
      seenReal.has(normalizedReal) ||
      seenSource.has(item.source_id)
    ) {
      droppedDuplicates += 1;
      continue;
    }
    seenReal.add(normalizedReal);
    seenSource.add(item.source_id);
    kept.push(item);
  }
  return { droppedDuplicates, kept };
};

const selectHoldout = (
  items: readonly CorpusItem[]
): readonly HoldoutEntry[] => {
  const byChannel: Record<Channel, CorpusItem[]> = {
    adr: [],
    commit: [],
    review: [],
  };
  for (const item of items) {
    byChannel[item.channel].push(item);
  }

  const chosen: HoldoutEntry[] = [];
  for (const channel of ["review", "adr", "commit"] as const) {
    const pool = byChannel[channel].toSorted((a, b) =>
      stableScore("holdout", a.source_id).localeCompare(
        stableScore("holdout", b.source_id)
      )
    );
    const target =
      pool.length < 3
        ? 0
        : Math.min(
            HOLDOUT_CAPS[channel],
            Math.max(1, Math.floor(pool.length * 0.2))
          );
    for (const item of pool.slice(0, target)) {
      chosen.push({
        channel: item.channel,
        prompt: item.prompt,
        real: item.real,
        source_id: item.source_id,
      });
    }
  }
  return [...chosen, ...STANDING_TASTE_PROBES];
};

export const buildCorpus = Effect.fnUntraced(function* buildCorpus(
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const corpusDir = path.join(root, "corpus");
  const dataDir = path.join(root, "data");
  const evalsDir = path.join(root, "evals");

  const reviews = yield* readOptionalJsonl(
    reviewRowSchema,
    path.join(corpusDir, "reviews_raw.jsonl")
  );
  const adrs = yield* readOptionalJsonl(
    adrRowSchema,
    path.join(corpusDir, "adr_raw.jsonl")
  );
  const commits = yield* readOptionalJsonl(
    commitRowSchema,
    path.join(corpusDir, "commits_raw.jsonl")
  );

  const rawItems: CorpusItem[] = [
    ...reviews.map((row) => ({
      channel: "review" as const,
      prompt: formatReviewPrompt(row, stableVariantIndex(row.source_id, 3)),
      real: truncateChars(strip(row.body), MAX_REAL_CHARS),
      source_id: row.source_id,
    })),
    ...adrs.map((row) => ({
      channel: "adr" as const,
      prompt: formatAdrPrompt(row, stableVariantIndex(row.source_id, 3)),
      real: truncateChars(strip(row.decisions), MAX_REAL_CHARS),
      source_id: row.source_id,
    })),
    ...commits.map((row) => ({
      channel: "commit" as const,
      prompt: formatCommitPrompt(row, stableVariantIndex(row.source_id, 3)),
      real: truncateChars(strip(row.body), MAX_REAL_CHARS),
      source_id: row.source_id,
    })),
  ];

  const { droppedDuplicates, kept } = dedupeItems(rawItems);
  if (kept.length === 0) {
    return yield* new EmptyCorpusError({
      message: `No corpus items found under ${corpusDir}. Run 'make extract' first.`,
    });
  }

  const holdoutPath = path.join(evalsDir, "holdout.jsonl");
  const holdoutShaPath = path.join(evalsDir, "holdout.sha256");

  let holdout: readonly HoldoutEntry[];
  let holdoutFrozen = false;
  let existingHoldoutBytes: Uint8Array | null = null;
  if (yield* fs.exists(holdoutPath)) {
    holdoutFrozen = true;
    const bytes = yield* fs.readFile(holdoutPath);
    existingHoldoutBytes = bytes;
    const rawHoldout = yield* decodeText(bytes);
    holdout = yield* parseJsonl(holdoutRowSchema, rawHoldout, holdoutPath);
  } else {
    holdout = selectHoldout(kept);
  }

  const holdoutSources = new Set(
    holdout
      .map((entry) => entry.source_id)
      .filter((id): id is string => Boolean(id))
  );
  const holdoutReals = new Set(
    holdout
      .map((entry) => (entry.real ? normalize(entry.real) : ""))
      .filter(Boolean)
  );
  const holdoutPrefixes = [...holdoutReals]
    .map((text) => [...text].slice(0, 80).join(""))
    .filter((prefix) => [...prefix].length >= 20);

  let excludedByHoldout = 0;
  const trainable: CorpusItem[] = [];
  for (const item of kept) {
    const normalizedReal = normalize(item.real);
    const normalizedPrompt = normalize(item.prompt);
    const promptMentionsHoldout =
      holdoutPrefixes.some((prefix) => normalizedPrompt.includes(prefix)) ||
      [...holdoutSources].some((id) => item.prompt.includes(id));
    if (
      holdoutSources.has(item.source_id) ||
      holdoutReals.has(normalizedReal) ||
      promptMentionsHoldout
    ) {
      excludedByHoldout += 1;
      continue;
    }
    trainable.push(item);
  }

  const orderedTrainable = trainable.toSorted((a, b) =>
    stableScore("split", a.source_id).localeCompare(
      stableScore("split", b.source_id)
    )
  );

  if (orderedTrainable.length < 2) {
    return yield* new EmptyCorpusError({
      message: `Need at least 2 non-holdout corpus items to build train/valid splits (found ${orderedTrainable.length}).`,
    });
  }

  yield* fs.makeDirectory(dataDir, { recursive: true });
  yield* fs.makeDirectory(evalsDir, { recursive: true });

  if (existingHoldoutBytes === null) {
    const serialized = formatJsonl(holdout);
    yield* fs.writeFileString(holdoutPath, serialized);
    const sha = createHash("sha256")
      .update(Buffer.from(serialized, "utf-8"))
      .digest("hex");
    yield* fs.writeFileString(holdoutShaPath, `${sha}\n`);
  } else if (!(yield* fs.exists(holdoutShaPath))) {
    const sha = createHash("sha256").update(existingHoldoutBytes).digest("hex");
    yield* fs.writeFileString(holdoutShaPath, `${sha}\n`);
  }

  const validItemCount = Math.max(
    1,
    Math.min(
      orderedTrainable.length - 1,
      Math.round(orderedTrainable.length * VALID_FRACTION)
    )
  );
  const validItems = orderedTrainable.slice(0, validItemCount);
  const trainItems = orderedTrainable.slice(validItemCount);

  const trainExamples = trainItems.flatMap(emitTwoVariants);
  const validExamples = validItems.flatMap(emitTwoVariants);

  yield* fs.writeFileString(
    path.join(dataDir, "train.jsonl"),
    formatJsonl(trainExamples)
  );
  yield* fs.writeFileString(
    path.join(dataDir, "valid.jsonl"),
    formatJsonl(validExamples)
  );

  const holdoutBytes = yield* fs.readFile(holdoutPath);
  const holdoutSha = createHash("sha256").update(holdoutBytes).digest("hex");

  const stats = {
    channels: {
      adr: adrs.length,
      commit: commits.length,
      review: reviews.length,
    },
    dropped_duplicates: droppedDuplicates,
    excluded_by_holdout: excludedByHoldout,
    holdout_examples: holdout.length,
    holdout_frozen_reused: holdoutFrozen,
    holdout_sha256: holdoutSha,
    train_examples: trainExamples.length,
    train_items: trainItems.length,
    valid_examples: validExamples.length,
    valid_items: validItems.length,
  };

  yield* fs.writeFileString(
    path.join(corpusDir, "stats.json"),
    formatJsonPretty(stats)
  );

  return stats;
});

if (isEntrypoint(process.argv[1], import.meta.filename)) {
  const command = Command.make("build-corpus", {}, () =>
    Effect.gen(function* runBuild() {
      const root = yield* corpusRoot;
      const stats = yield* buildCorpus(root);
      yield* Console.log(formatJsonPretty(stats).trimEnd());
    })
  ).pipe(
    Command.withDescription(
      "Build deduplicated train/valid/frozen-holdout JSONL splits for gavin-review."
    )
  );
  NodeRuntime.runMain(
    Command.run(command, { version: "1.0.0" }).pipe(
      Effect.provide(NodeServices.layer)
    )
  );
}
