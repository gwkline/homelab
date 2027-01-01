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
  asRecord,
  gitRoot,
  parseJsonl,
  readUtf8,
  refuseRepoPath,
} from "./io.ts";
import { shuffleRows as shuffleWithSeed } from "./stats.ts";

export const shuffleRows = shuffleWithSeed;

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
  const config = await loadClassConfig(options.classConfigPath);
  const pending = await loadPendingRows(home);
  const labeled = new Map(
    parseJsonl(await readUtf8(options.labeledPath), options.labeledPath).map(
      (entry, index) => {
        const row = asRecord(entry, `labeled[${index}]`);
        return [String(row.id), row] as const;
      }
    )
  );
  const prior = await readOptional(nodePath.join(home, "data", GATE_V2_HAND));
  const done = new Set(
    prior === null
      ? []
      : parseJsonl(prior, GATE_V2_HAND).map((entry, index) =>
          String(asRecord(entry, `hand[${index}]`).id)
        )
  );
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
  const showSuggestions = options.suggestions !== false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const votes: { id: string; label: string }[] = [];
  try {
    for (const row of todo) {
      const id = String(row.id);
      const mail = labeled.get(id) ?? {};
      const suggested = String(row.suggested_label ?? "");
      process.stdout.write(
        `\n${id}\nFrom: ${String(mail.from ?? "")}\nSubject: ${String(mail.subject ?? "")}\n${String(mail.snippet ?? "")}\n${
          showSuggestions && suggested !== "" ? `suggested: ${suggested}\n` : ""
        }[r]eply [w]ait_for_gavin [a]rchive [u]nsubscribe\n`
      );
      // oxlint-disable-next-line no-await-in-loop -- labeling is sequential by design
      const raw = await rl.question("> ");
      votes.push({
        id,
        label: acceptLabel(
          raw.trim().toLowerCase(),
          suggested,
          showSuggestions,
          config
        ),
      });
    }
  } finally {
    rl.close();
  }
  await applyHandLabels({
    home,
    labels: votes,
    repoRoot,
    ...(options.classConfigPath === undefined
      ? {}
      : { classConfigPath: options.classConfigPath }),
  });
};
