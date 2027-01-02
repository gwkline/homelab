// @effect-diagnostics asyncFunction:off -- local hand-label CLI files
import { readdir } from "node:fs/promises";
import nodePath from "node:path";
import { createInterface } from "node:readline/promises";

import { loadClassConfig, mapLabel } from "./classifier-classes.ts";
import type { ClassConfig } from "./classifier-classes.ts";
import {
  applyHandLabels,
  GATE_V2_HAND,
  GATE_V2_PENDING,
  GATE_V2_SLICES,
} from "./gate-v2.ts";
import {
  appendPrivateSync,
  asRecord,
  gitRoot,
  parseJsonl,
  readUtf8,
  refuseRepoPath,
} from "./io.ts";
import { shuffleRows as shuffleWithSeed } from "./stats.ts";

export const shuffleRows = shuffleWithSeed;

export interface HandLabelVote {
  readonly id: string;
  readonly label: string;
}

export interface HandLabelPrompt {
  readonly id: string;
  readonly from: string;
  readonly subject: string;
  readonly snippet: string;
  readonly suggested: string;
}

const readOptional = async (path: string): Promise<string | null> => {
  try {
    return await readUtf8(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
};

const loadIdList = async (path: string): Promise<string[]> => {
  const text = await readUtf8(path);
  const trimmed = text.trim();
  if (trimmed.startsWith("[")) {
    const raw = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(raw)) {
      throw new TypeError(`${path}: expected an id array`);
    }
    return raw.map(String);
  }
  return parseJsonl(text, path).map((entry, index) => {
    if (typeof entry === "string") {
      return entry;
    }
    const row = asRecord(entry, `${path}[${index}]`);
    if (typeof row.id !== "string") {
      throw new TypeError(`${path}[${index}]: missing id`);
    }
    return row.id;
  });
};

export const acceptLabel = (
  key: string,
  _suggested: string,
  _suggestions: boolean,
  config?: ClassConfig
): string => {
  if (key === "") {
    throw new Error("an explicit key is required to accept a label");
  }
  if (config === undefined) {
    const fallback: Record<string, string> = {
      a: "archive",
      r: "reply",
      u: "unsubscribe",
      w: "wait_for_gavin",
    };
    const mapped = fallback[key];
    if (mapped === undefined) {
      throw new Error(`unknown label key ${key}`);
    }
    return mapped;
  }
  return config.keys[key] ?? mapLabel(key, config, key);
};

export const loadHandLabels = async (
  path: string
): Promise<HandLabelVote[]> => {
  const text = await readOptional(path);
  if (text === null || text.trim() === "") {
    return [];
  }
  return parseJsonl(text, path).map((entry, index) => {
    const row = asRecord(entry, `${path}[${index}]`);
    return { id: String(row.id), label: String(row.label) };
  });
};

export const appendHandLabel = async (
  path: string,
  vote: HandLabelVote
): Promise<void> => {
  await appendPrivateSync(path, `${JSON.stringify(vote)}\n`);
};

const loadPendingRows = async (
  home: string
): Promise<Record<string, unknown>[]> => {
  const dataDir = nodePath.join(home, "data");
  const rows = parseJsonl(
    await readUtf8(nodePath.join(dataDir, GATE_V2_PENDING)),
    GATE_V2_PENDING
  ).map((entry, index) => asRecord(entry, `pending[${index}]`));
  try {
    for (const name of await readdir(nodePath.join(dataDir, GATE_V2_SLICES))) {
      if (!name.endsWith(".jsonl")) {
        continue;
      }
      const path = nodePath.join(dataDir, GATE_V2_SLICES, name);
      // oxlint-disable-next-line no-await-in-loop -- slice files are few and stay ordered
      const text = await readUtf8(path);
      rows.push(
        ...parseJsonl(text, path).map((entry, index) =>
          asRecord(entry, `${name}[${index}]`)
        )
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  return rows;
};

export const runHandLabelSession = async (options: {
  readonly prompts: readonly HandLabelPrompt[];
  readonly votesPath: string;
  readonly suggestions: boolean;
  readonly classConfigPath?: string;
  readonly ask: (prompt: HandLabelPrompt) => Promise<string | null>;
  readonly write?: (text: string) => void;
}): Promise<{
  readonly votes: readonly HandLabelVote[];
  readonly interrupted: boolean;
}> => {
  const config = await loadClassConfig(options.classConfigPath);
  const write = options.write ?? ((text: string) => process.stdout.write(text));
  const saved = await loadHandLabels(options.votesPath);
  const done = new Set(saved.map((vote) => vote.id));
  const votes = [...saved];
  for (const prompt of options.prompts) {
    if (done.has(prompt.id)) {
      continue;
    }
    write(
      `\n${prompt.id}\nFrom: ${prompt.from}\nSubject: ${prompt.subject}\n${prompt.snippet}\n${
        options.suggestions && prompt.suggested !== ""
          ? `suggested: ${prompt.suggested}\n`
          : ""
      }[r]eply [w]ait_for_gavin [a]rchive [u]nsubscribe\n`
    );
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- labeling is sequential by design
      const raw = await options.ask(prompt);
      if (raw === null) {
        return { interrupted: true, votes };
      }
      try {
        const label = acceptLabel(
          raw.trim().toLowerCase(),
          prompt.suggested,
          options.suggestions,
          config
        );
        const vote = { id: prompt.id, label };
        // oxlint-disable-next-line no-await-in-loop -- each vote is fsynced before the next prompt
        await appendHandLabel(options.votesPath, vote);
        votes.push(vote);
        done.add(prompt.id);
        break;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        write(`${message}\n`);
      }
    }
  }
  return { interrupted: false, votes };
};

export const runHandLabelCli = async (options: {
  readonly home: string;
  readonly labeledPath: string;
  readonly classConfigPath?: string;
  readonly repoRoot?: string | null;
  readonly idsPath?: string;
  readonly seed?: number;
  readonly suggestions?: boolean;
}): Promise<void> => {
  const home = nodePath.resolve(options.home);
  const repoRoot =
    options.repoRoot === undefined ? gitRoot(process.cwd()) : options.repoRoot;
  refuseRepoPath(home, repoRoot);
  const pending = await loadPendingRows(home);
  const labeled = new Map(
    parseJsonl(await readUtf8(options.labeledPath), options.labeledPath).map(
      (entry, index) => {
        const row = asRecord(entry, `labeled[${index}]`);
        return [String(row.id), row] as const;
      }
    )
  );
  const votesPath = nodePath.join(home, "data", GATE_V2_HAND);
  const prior = await loadHandLabels(votesPath);
  const done = new Set(prior.map((vote) => vote.id));
  const wanted =
    options.idsPath === undefined
      ? null
      : new Set(await loadIdList(options.idsPath));
  const pendingTodo = pending.filter(
    (row) =>
      row.label_source === "pending" &&
      !done.has(String(row.id)) &&
      (wanted === null || wanted.has(String(row.id)))
  );
  const todo = shuffleRows(pendingTodo, options.seed ?? 1);
  const prompts = todo.map((row) => {
    const id = String(row.id);
    const mail = labeled.get(id) ?? {};
    return {
      from: String(mail.from ?? row.from ?? ""),
      id,
      snippet: String(mail.snippet ?? row.snippet ?? ""),
      subject: String(mail.subject ?? row.subject ?? ""),
      suggested: String(row.suggested_label ?? ""),
    };
  });
  const abort = new AbortController();
  const onSigint = () => {
    abort.abort();
  };
  process.on("SIGINT", onSigint);
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let interrupted = false;
  try {
    const session = await runHandLabelSession({
      ask: async () => {
        if (abort.signal.aborted) {
          return null;
        }
        try {
          return await rl.question("> ", { signal: abort.signal });
        } catch {
          return null;
        }
      },
      prompts,
      suggestions: options.suggestions !== false,
      votesPath,
      ...(options.classConfigPath === undefined
        ? {}
        : { classConfigPath: options.classConfigPath }),
    });
    ({ interrupted } = session);
    await applyHandLabels({
      home,
      labels: session.votes,
      repoRoot,
      ...(options.classConfigPath === undefined
        ? {}
        : { classConfigPath: options.classConfigPath }),
    });
  } finally {
    process.off("SIGINT", onSigint);
    rl.close();
  }
  if (interrupted) {
    process.stdout.write("saved labels and stopped\n");
  }
};
