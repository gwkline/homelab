// @effect-diagnostics asyncFunction:off -- local review CLI files
import { randomInt } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Schema } from "effect";

import { RewriteRequestSchema } from "./rewrite.ts";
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

export const preparePairs = async (
  cases: readonly (typeof ReviewCase.Type)[],
  rewrite: (input: RewriteRequest) => Promise<{ rewrite: string }>,
  chooseSide = () => randomInt(2)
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
    if (chooseSide() === 0) {
      key.push({ grounded: "A", id });
      pairs.push({ A: grounded, B: ungrounded, id });
    } else {
      key.push({ grounded: "B", id });
      pairs.push({ A: ungrounded, B: grounded, id });
    }
  }
  return { key, pairs };
};

export const scorePairs = (
  key: readonly (typeof KeyEntry.Type)[],
  votes: readonly (typeof Vote.Type)[]
) => {
  const ids = idsOf(key);
  idsOf(votes);
  if (votes.length !== key.length || votes.some(({ id }) => !ids.has(id))) {
    throw new Error("Record one preference for every blinded pair");
  }
  const groundedSide = new Map(key.map(({ grounded, id }) => [id, grounded]));
  const score = {
    grounded: 0,
    groundedLightPass: 0,
    neither: 0,
    ungrounded: 0,
    ungroundedLightPass: 0,
  };
  for (const { id, lightPass, preferred } of votes) {
    if (preferred === "neither") {
      if (lightPass) {
        throw new Error("A 'neither' preference cannot count as sendable");
      }
      score.neither += 1;
    } else if (preferred === groundedSide.get(id)) {
      score.grounded += 1;
      score.groundedLightPass += Number(lightPass);
    } else {
      score.ungrounded += 1;
      score.ungroundedLightPass += Number(lightPass);
    }
  }
  return { ...score, total: key.length };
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
  const { key, pairs } = await preparePairs(cases, rewrite);
  const options = { flag: "wx", mode: 0o600 };
  await writeFile(keyPath, JSON.stringify(key, null, 2), options);
  await writeFile(pairsPath, JSON.stringify(pairs, null, 2), options);
  return pairs.length;
};

export const scoreReview = async (keyPath: string, votesPath: string) => {
  const [key, votes] = await Promise.all([
    load(keyPath, Schema.Array(KeyEntry)),
    load(votesPath, Schema.Array(Vote)),
  ]);
  return scorePairs(key, votes);
};
