// @effect-diagnostics asyncFunction:off -- local review CLI files
import { randomInt, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect, Schema } from "effect";

import { SYNTHETIC_CASES, SYNTHETIC_EXEMPLARS } from "./ab-synthetic.ts";
import type { SyntheticCase, SyntheticChannel } from "./ab-synthetic.ts";
import type { SyntheticConfig } from "./config.ts";
import { createChatClient } from "./llm-client.ts";
import { createRewriter, RewriteRequestSchema } from "./rewrite.ts";
import type { RewriteRequest } from "./rewrite.ts";

const Slot = Schema.Literals(["A", "B"]);
const ReviewCase = Schema.Struct({
  id: Schema.NonEmptyString,
  request: RewriteRequestSchema,
  ungrounded: Schema.NonEmptyString,
});
const KeyEntry = Schema.Struct({
  grounded: Slot,
  id: Schema.NonEmptyString,
});
const FinetuneKeyEntry = Schema.Struct({
  finetune: Slot,
  id: Schema.NonEmptyString,
});
const Vote = Schema.Struct({
  id: Schema.NonEmptyString,
  lightPass: Schema.Boolean,
  preferred: Schema.Literals(["A", "B", "neither"]),
});

const load = async <S extends Schema.Decoder<unknown>>(
  path: string,
  schema: S
) => {
  try {
    return Schema.decodeUnknownSync(schema)(
      JSON.parse(await readFile(path, "utf-8"))
    );
  } catch {
    throw new Error("Invalid or unreadable A/B input");
  }
};

const idsOf = (rows: readonly { id: string }[]) => {
  const ids = new Set(rows.map(({ id }) => id));
  if (!ids.size || ids.size !== rows.length) {
    throw new Error("A/B inputs require unique IDs and at least one case");
  }
  return ids;
};

const blind = (
  first: string,
  second: string,
  chooseSide: () => number
): { A: string; B: string; side: typeof Slot.Type } =>
  chooseSide() === 0
    ? { A: first, B: second, side: "A" }
    : { A: second, B: first, side: "B" };

const randomSide = () => randomInt(2);

export const preparePairs = async (
  cases: readonly (typeof ReviewCase.Type)[],
  rewrite: (input: RewriteRequest) => Promise<{ rewrite: string }>,
  chooseSide = randomSide
) => {
  idsOf(cases);
  if (cases.some(({ ungrounded }) => ungrounded.trim() === "")) {
    throw new Error("Ungrounded drafts must not be blank");
  }
  const key: (typeof KeyEntry.Type)[] = [];
  const pairs: { A: string; B: string; id: string }[] = [];
  for (const { id, request, ungrounded } of cases) {
    // oxlint-disable-next-line no-await-in-loop -- the local model serves one generation at a time
    const { rewrite: grounded } = await rewrite(request);
    const { side, ...candidates } = blind(grounded, ungrounded, chooseSide);
    key.push({ grounded: side, id });
    pairs.push({ ...candidates, id });
  }
  return { key, pairs };
};

const tally = (
  key: readonly { id: string; side: typeof Slot.Type }[],
  votes: readonly (typeof Vote.Type)[]
) => {
  const ids = idsOf(key);
  idsOf(votes);
  if (votes.length !== key.length || votes.some(({ id }) => !ids.has(id))) {
    throw new Error("Record one preference for every blinded pair");
  }
  const firstSide = new Map(key.map(({ id, side }) => [id, side]));
  const score = {
    first: 0,
    firstLightPass: 0,
    neither: 0,
    second: 0,
    secondLightPass: 0,
  };
  for (const { id, lightPass, preferred } of votes) {
    if (preferred === "neither") {
      if (lightPass) {
        throw new Error("A 'neither' preference cannot count as sendable");
      }
      score.neither += 1;
    } else if (preferred === firstSide.get(id)) {
      score.first += 1;
      score.firstLightPass += Number(lightPass);
    } else {
      score.second += 1;
      score.secondLightPass += Number(lightPass);
    }
  }
  return { ...score, total: key.length };
};

export const scorePairs = (
  key: readonly (typeof KeyEntry.Type)[],
  votes: readonly (typeof Vote.Type)[]
) => {
  const { first, firstLightPass, second, secondLightPass, ...rest } = tally(
    key.map(({ grounded, id }) => ({ id, side: grounded })),
    votes
  );
  return {
    grounded: first,
    groundedLightPass: firstLightPass,
    ungrounded: second,
    ungroundedLightPass: secondLightPass,
    ...rest,
  };
};

export const scoreFinetunePairs = (
  key: readonly (typeof FinetuneKeyEntry.Type)[],
  votes: readonly (typeof Vote.Type)[]
) => {
  const { first, firstLightPass, second, secondLightPass, ...rest } = tally(
    key.map(({ finetune, id }) => ({ id, side: finetune })),
    votes
  );
  return {
    finetune: first,
    finetuneLightPass: firstLightPass,
    rag: second,
    ragLightPass: secondLightPass,
    ...rest,
  };
};

// The fine-tune was trained on bare user turns that name the channel, with no
// system prompt (models/gavin-voice/scripts/build_corpus.py).
export const finetunePrompt = (request: SyntheticCase["request"]) => {
  const { audience, channel } = request;
  const opening = {
    blog: "Write a blog post",
    email: `Write an email to ${audience}`,
    text: `Write a text to ${audience}`,
  }[channel];
  return "draft" in request
    ? `${opening} that says: "${request.draft}"`
    : `${opening} about ${request.topic}`;
};

const syntheticKnowledge = (namespace: string, channel: SyntheticChannel) => ({
  search: ({ topK }: { topK?: number }) => {
    const results = SYNTHETIC_EXEMPLARS[channel]
      .slice(0, topK)
      .map((text, index) => {
        const id = `synthetic-${channel}-${index + 1}`;
        const timestamp = "2026-01-01T00:00:00Z";
        return {
          anchors: [
            { end: text.length, start: 0, type: "offset" as const },
          ] as const,
          chunkId: id,
          documentId: id,
          namespace,
          provenance: { ingestedAt: timestamp, ingestionEventId: id },
          scores: {
            bm25: null,
            fused: { rank: index + 1, score: 0 },
            vector: null,
          },
          source: {
            kind: "file" as const,
            path: `${channel}/${id}.md`,
            sourceId: id,
            url: null,
          },
          tags: [],
          text,
          title: id,
          version: {
            commit: null,
            createdAt: timestamp,
            status: "current" as const,
            versionId: id,
          },
        };
      });
    return Effect.succeed({
      mode: "bm25" as const,
      namespace,
      results,
      runId: "synthetic",
      topK: results.length,
      totalCandidates: results.length,
    });
  },
});

export const prepareSyntheticPairs = async (
  config: SyntheticConfig,
  chooseSide = randomSide
) => {
  const rag = createChatClient(config);
  const finetune = createChatClient({
    chatBaseUrl: config.finetuneBaseUrl,
    // mlx_lm.server answers in the raw base voice when `model` names one
    // (models/gavin-voice/SERVING.md, "Adapter-map trap").
    model: undefined,
    timeoutMs: config.timeoutMs,
  });
  const key: (typeof FinetuneKeyEntry.Type)[] = [];
  const pairs: {
    A: string;
    B: string;
    id: string;
    request: SyntheticCase["request"];
  }[] = [];
  // Every run asks the same cases, so the IDs carry the run: votes on one run's
  // pairs must not score against another run's key.
  const run = randomUUID().slice(0, 8);
  for (const { id: caseId, request } of SYNTHETIC_CASES) {
    const id = `${caseId}-${run}`;
    const rewrite = createRewriter(
      config,
      syntheticKnowledge(config.namespace, request.channel),
      rag
    );
    // oxlint-disable-next-line no-await-in-loop -- local models serve one generation at a time
    const { rewrite: ragText } = await rewrite(request);
    // oxlint-disable-next-line no-await-in-loop -- local models serve one generation at a time
    const tuned = await finetune.complete([
      { content: finetunePrompt(request), role: "user" },
    ]);
    if (!tuned) {
      throw new Error("The fine-tune returned a blank draft");
    }
    const { side, ...candidates } = blind(tuned, ragText, chooseSide);
    key.push({ finetune: side, id });
    pairs.push({ ...candidates, id, request });
  }
  return { key, pairs };
};

const writeReview = async (
  { key, pairs }: { key: readonly unknown[]; pairs: readonly unknown[] },
  pairsPath: string,
  keyPath: string
) => {
  const options = { flag: "wx", mode: 0o600 };
  await writeFile(keyPath, JSON.stringify(key, null, 2), options);
  await writeFile(pairsPath, JSON.stringify(pairs, null, 2), options);
  return pairs.length;
};

export const prepareReview = async (
  inputPath: string,
  pairsPath: string,
  keyPath: string,
  rewrite: Parameters<typeof preparePairs>[1]
): Promise<number> => {
  if (
    new Set(
      [inputPath, pairsPath, keyPath].map((file) => nodePath.resolve(file))
    ).size !== 3
  ) {
    throw new Error("A/B input, pairs, and key must be separate files");
  }
  const cases = await load(inputPath, Schema.Array(ReviewCase));
  return writeReview(await preparePairs(cases, rewrite), pairsPath, keyPath);
};

export const prepareSyntheticReview = async (
  pairsPath: string,
  keyPath: string,
  config: SyntheticConfig
): Promise<number> => {
  if (nodePath.resolve(pairsPath) === nodePath.resolve(keyPath)) {
    throw new Error("A/B pairs and key must be separate files");
  }
  return writeReview(await prepareSyntheticPairs(config), pairsPath, keyPath);
};

export const scoreReview = async (keyPath: string, votesPath: string) => {
  const [key, votes] = await Promise.all([
    load(
      keyPath,
      Schema.Union([Schema.Array(KeyEntry), Schema.Array(FinetuneKeyEntry)])
    ),
    load(votesPath, Schema.Array(Vote)),
  ]);
  return key.every((entry) => "finetune" in entry)
    ? scoreFinetunePairs(key, votes)
    : scorePairs(key, votes);
};
