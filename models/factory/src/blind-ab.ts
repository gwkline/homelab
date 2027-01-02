// @effect-diagnostics asyncFunction:off -- local A/B files and loopback models
import { randomInt } from "node:crypto";
import { mkdir } from "node:fs/promises";
import nodePath from "node:path";
import { createInterface } from "node:readline/promises";

import {
  asRecord,
  gitRoot,
  parseJsonl,
  readUtf8,
  refuseRepoPath,
  writePrivate,
  writePrivateNew,
} from "./io.ts";
import {
  detectionReport,
  keepRateReport,
  mulberry32,
  winRateReport,
} from "./stats.ts";

export type VoteChoice = "A" | "B" | "tie";
export type AbMode = "prefer" | "detect" | "keep";

export interface HoldoutItem {
  readonly id: string;
  readonly channel: string;
  readonly prompt: string;
  readonly real?: string;
}

export interface GenerationItem {
  readonly id: string;
  readonly channel: string;
  readonly prompt: string;
  readonly text: string;
}

export interface BlindPair {
  readonly id: string;
  readonly channel: string;
  readonly prompt: string;
  readonly A: string;
  readonly B: string;
}

export interface PreferKey {
  readonly id: string;
  readonly challenger: "A" | "B";
}

export interface DetectKey {
  readonly id: string;
  readonly real: "A" | "B";
}

const itemId = (
  row: Record<string, unknown>,
  index: number,
  fallback: string
): string => {
  if (typeof row.id === "string" && row.id.length > 0) {
    return row.id;
  }
  if (typeof row.source_id === "string" && row.source_id.length > 0) {
    return row.source_id;
  }
  return `${fallback}-${index}`;
};

export const loadHoldout = async (path: string): Promise<HoldoutItem[]> => {
  const text = await readUtf8(path);
  const raw = text.trim().startsWith("[")
    ? (JSON.parse(text) as unknown)
    : parseJsonl(text, path);
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`${path}: empty holdout`);
  }
  return raw.map((entry, index) => {
    const row = asRecord(entry, `${path}[${index}]`);
    if (typeof row.prompt !== "string" || typeof row.channel !== "string") {
      throw new TypeError(
        `${path}[${index}]: holdout needs channel and prompt`
      );
    }
    return {
      channel: row.channel,
      id: itemId(row, index, "holdout"),
      prompt: row.prompt,
      ...(typeof row.real === "string" ? { real: row.real } : {}),
    };
  });
};

const generationText = (row: Record<string, unknown>): string | undefined => {
  for (const key of ["text", "gen", "output", "completion"]) {
    if (typeof row[key] === "string") {
      return row[key];
    }
  }
  return undefined;
};

export const loadGenerations = async (
  path: string,
  arm?: string
): Promise<GenerationItem[]> => {
  const text = await readUtf8(path);
  const parsed = JSON.parse(
    text.trim().startsWith("[") || text.trim().startsWith("{")
      ? text
      : `[${parseJsonl(text, path)
          .map((row) => JSON.stringify(row))
          .join(",")}]`
  ) as unknown;
  let rows: unknown[];
  if (Array.isArray(parsed)) {
    rows = parsed;
  } else {
    const record = asRecord(parsed, path);
    const selected = arm ?? (record.ft === undefined ? "base" : "ft");
    const armRows = record[selected];
    if (!Array.isArray(armRows)) {
      throw new TypeError(`${path}: missing generation arm ${selected}`);
    }
    rows = armRows;
  }
  return rows.map((entry, index) => {
    const row = asRecord(entry, `${path}[${index}]`);
    const generated = generationText(row);
    if (generated === undefined) {
      throw new Error(`${path}[${index}]: missing generation text`);
    }
    return {
      channel: typeof row.channel === "string" ? row.channel : "",
      id: itemId(row, index, "gen"),
      prompt: typeof row.prompt === "string" ? row.prompt : "",
      text: generated,
    };
  });
};

const matchGeneration = (
  item: HoldoutItem,
  gens: readonly GenerationItem[],
  used: Set<number>
): GenerationItem => {
  const index = gens.findIndex(
    (gen, i) =>
      !used.has(i) &&
      ((gen.id === item.id && gen.id.length > 0) ||
        (gen.prompt === item.prompt &&
          (gen.channel === "" || gen.channel === item.channel)))
  );
  if (index === -1) {
    throw new Error(`no generation matched holdout item ${item.id}`);
  }
  used.add(index);
  const found = gens[index];
  if (found === undefined) {
    throw new Error(`no generation matched holdout item ${item.id}`);
  }
  return found;
};

const loopbackUrl = (raw: string): URL => {
  const url = new URL(raw);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error("model endpoints must be loopback");
  }
  return url;
};

export const generateFromEndpoint = async (
  baseUrl: string,
  prompt: string
): Promise<string> => {
  const url = loopbackUrl(baseUrl);
  const response = await fetch(new URL("/v1/chat/completions", url), {
    body: JSON.stringify({
      messages: [{ content: prompt, role: "user" }],
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    throw new Error(`loopback model returned ${response.status}`);
  }
  const body = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const text = body.choices?.[0]?.message?.content;
  if (typeof text !== "string" || text.trim() === "") {
    throw new Error("loopback model returned a blank completion");
  }
  return text;
};

export const chooseSide = (seed?: number, index = 0): 0 | 1 => {
  if (seed === undefined) {
    return randomInt(2) as 0 | 1;
  }
  return mulberry32(seed + index)() < 0.5 ? 0 : 1;
};

export interface KeepItem {
  readonly id: string;
  readonly channel: string;
  readonly prompt: string;
  readonly text: string;
}

export const prepareKeepItems = (options: {
  readonly holdout: readonly HoldoutItem[];
  readonly candidate: readonly GenerationItem[];
}): KeepItem[] => {
  const used = new Set<number>();
  return options.holdout.map((item) => {
    const generated = matchGeneration(item, options.candidate, used);
    return {
      channel: item.channel,
      id: item.id,
      prompt: item.prompt,
      text: generated.text,
    };
  });
};

export const preparePreferPairs = (options: {
  readonly holdout: readonly HoldoutItem[];
  readonly challenger: readonly GenerationItem[];
  readonly baseline: readonly GenerationItem[];
  readonly seed?: number;
}): { pairs: BlindPair[]; key: PreferKey[] } => {
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const pairs: BlindPair[] = [];
  const key: PreferKey[] = [];
  for (const [index, item] of options.holdout.entries()) {
    const left = matchGeneration(item, options.challenger, usedA);
    const right = matchGeneration(item, options.baseline, usedB);
    const challengerSide = chooseSide(options.seed, index) === 0 ? "A" : "B";
    pairs.push({
      A: challengerSide === "A" ? left.text : right.text,
      B: challengerSide === "B" ? left.text : right.text,
      channel: item.channel,
      id: item.id,
      prompt: item.prompt,
    });
    key.push({ challenger: challengerSide, id: item.id });
  }
  return { key, pairs };
};

export const prepareDetectPairs = (options: {
  readonly holdout: readonly HoldoutItem[];
  readonly model: readonly GenerationItem[];
  readonly seed?: number;
}): { pairs: BlindPair[]; key: DetectKey[] } => {
  const used = new Set<number>();
  const pairs: BlindPair[] = [];
  const key: DetectKey[] = [];
  for (const [index, item] of options.holdout.entries()) {
    if (item.real === undefined || item.real.trim() === "") {
      continue;
    }
    const generated = matchGeneration(item, options.model, used);
    const realSide = chooseSide(options.seed, index) === 0 ? "A" : "B";
    pairs.push({
      A: realSide === "A" ? item.real : generated.text,
      B: realSide === "B" ? item.real : generated.text,
      channel: item.channel,
      id: item.id,
      prompt: item.prompt,
    });
    key.push({ id: item.id, real: realSide });
  }
  if (pairs.length === 0) {
    throw new Error("detection mode needs holdout rows with real text");
  }
  return { key, pairs };
};

export const writeAbRun = async (options: {
  readonly outDir: string;
  readonly pairs: readonly BlindPair[];
  readonly key: readonly unknown[];
  readonly repoRoot?: string | null;
}): Promise<void> => {
  const outDir = nodePath.resolve(options.outDir);
  const repoRoot =
    options.repoRoot === undefined ? gitRoot(process.cwd()) : options.repoRoot;
  refuseRepoPath(outDir, repoRoot);
  await mkdir(outDir, { recursive: true });
  await writePrivateNew(
    nodePath.join(outDir, "pairs.json"),
    `${JSON.stringify(options.pairs, null, 2)}\n`
  );
  await writePrivateNew(
    nodePath.join(outDir, "key.json"),
    `${JSON.stringify(options.key, null, 2)}\n`
  );
};

export const collectVotesCli = async (options: {
  readonly pairsPath: string;
  readonly votesPath: string;
  readonly mode: AbMode;
  readonly repoRoot?: string | null;
}): Promise<void> => {
  const repoRoot =
    options.repoRoot === undefined ? gitRoot(process.cwd()) : options.repoRoot;
  refuseRepoPath(options.votesPath, repoRoot);
  const rawItems = JSON.parse(await readUtf8(options.pairsPath)) as unknown[];
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const votes: unknown[] = [];
  try {
    for (const item of rawItems) {
      const pair = item as BlindPair & KeepItem;
      if (options.mode === "keep") {
        process.stdout.write(
          `\n[${pair.channel}] ${pair.id}\n${pair.prompt}\n\n${pair.text}\n`
        );
        // oxlint-disable-next-line no-await-in-loop -- voting is sequential by design
        const raw = await rl.question("keep or discard? ");
        const answer = raw.trim().toLowerCase();
        if (answer !== "keep" && answer !== "discard") {
          throw new Error("keep votes must be keep or discard");
        }
        votes.push({ id: pair.id, keep: answer === "keep" });
        continue;
      }
      process.stdout.write(
        `\n[${pair.channel}] ${pair.id}\n${pair.prompt}\n\nA:\n${pair.A}\n\nB:\n${pair.B}\n`
      );
      if (options.mode === "detect") {
        // oxlint-disable-next-line no-await-in-loop -- voting is sequential by design
        const raw = await rl.question("which is real (A/B)? ");
        const answer = raw.trim().toUpperCase();
        if (answer !== "A" && answer !== "B") {
          throw new Error("detection votes must be A or B");
        }
        votes.push({ id: pair.id, real: answer });
      } else {
        // oxlint-disable-next-line no-await-in-loop -- voting is sequential by design
        const raw = await rl.question("prefer A, B, or tie? ");
        const answer = raw.trim();
        const choice =
          answer.toLowerCase() === "tie" ? "tie" : answer.toUpperCase();
        if (choice !== "A" && choice !== "B" && choice !== "tie") {
          throw new Error("preference votes must be A, B, or tie");
        }
        votes.push({ id: pair.id, preferred: choice });
      }
    }
  } finally {
    rl.close();
  }
  await writePrivate(
    options.votesPath,
    `${votes.map((vote) => JSON.stringify(vote)).join("\n")}\n`
  );
};

const loadVotes = async (path: string): Promise<Record<string, unknown>[]> =>
  parseJsonl(await readUtf8(path), path).map((entry, index) =>
    asRecord(entry, `${path}[${index}]`)
  );

export const scorePrefer = async (options: {
  readonly keyPath: string;
  readonly votesPath: string;
  readonly minDecided?: number;
  readonly channels?: readonly string[];
}): Promise<Record<string, unknown>> => {
  const key = JSON.parse(await readUtf8(options.keyPath)) as PreferKey[];
  const votes = await loadVotes(options.votesPath);
  const pairs = JSON.parse(
    await readUtf8(
      nodePath.join(nodePath.dirname(options.keyPath), "pairs.json")
    )
  ) as BlindPair[];
  const channelById = new Map(pairs.map((pair) => [pair.id, pair.channel]));
  const voteById = new Map(votes.map((vote) => [String(vote.id), vote]));
  const channels = options.channels ?? [
    ...new Set(pairs.map((pair) => pair.channel)),
  ];
  const scoreChannel = (channel?: string) => {
    let wins = 0;
    let losses = 0;
    let ties = 0;
    for (const entry of key) {
      if (channel !== undefined && channelById.get(entry.id) !== channel) {
        continue;
      }
      const vote = voteById.get(entry.id);
      if (vote === undefined) {
        continue;
      }
      if (vote.preferred === "tie") {
        ties += 1;
      } else if (vote.preferred === entry.challenger) {
        wins += 1;
      } else if (vote.preferred === "A" || vote.preferred === "B") {
        losses += 1;
      }
    }
    return winRateReport({
      losses,
      minDecided: options.minDecided ?? 90,
      targetWinRate: 0.7,
      ties,
      wins,
    });
  };
  return {
    byChannel: Object.fromEntries(
      channels.map((channel) => [channel, scoreChannel(channel)])
    ),
    overall: scoreChannel(),
  };
};

export const scoreDetect = async (options: {
  readonly keyPath: string;
  readonly votesPath: string;
  readonly channels?: readonly string[];
}): Promise<Record<string, unknown>> => {
  const key = JSON.parse(await readUtf8(options.keyPath)) as DetectKey[];
  const votes = await loadVotes(options.votesPath);
  const pairs = JSON.parse(
    await readUtf8(
      nodePath.join(nodePath.dirname(options.keyPath), "pairs.json")
    )
  ) as BlindPair[];
  const channelById = new Map(pairs.map((pair) => [pair.id, pair.channel]));
  const voteById = new Map(votes.map((vote) => [String(vote.id), vote]));
  const channels = options.channels ?? [
    ...new Set(pairs.map((pair) => pair.channel)),
  ];
  const scoreChannel = (channel?: string) => {
    let correct = 0;
    let n = 0;
    for (const entry of key) {
      if (channel !== undefined && channelById.get(entry.id) !== channel) {
        continue;
      }
      const vote = voteById.get(entry.id);
      if (vote === undefined) {
        continue;
      }
      n += 1;
      if (vote.real === entry.real) {
        correct += 1;
      }
    }
    return detectionReport({ correct, maxAccuracy: 0.6, n });
  };
  return {
    byChannel: Object.fromEntries(
      channels.map((channel) => [channel, scoreChannel(channel)])
    ),
    overall: scoreChannel(),
  };
};

export const scoreKeep = async (votesPath: string) => {
  const votes = await loadVotes(votesPath);
  const keep = votes.filter((vote) => vote.keep === true).length;
  return keepRateReport({ keep, minKeepRate: 0.4, n: votes.length });
};
