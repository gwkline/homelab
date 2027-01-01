import nodePath from "node:path";
// @effect-diagnostics asyncFunction:off -- local hand-label CLI files
import { createInterface } from "node:readline/promises";

import { loadClassConfig, mapLabel } from "./classifier-classes.ts";
import { applyHandLabels, GATE_V2_PENDING } from "./gate-v2.ts";
import { gitRoot, parseJsonl, readUtf8, refuseRepoPath } from "./io.ts";
import { mulberry32 } from "./stats.ts";

const asRecord = (value: unknown, context: string): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${context}: expected an object`);
  }
  return value as Record<string, unknown>;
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

export const shuffleRows = <T>(items: readonly T[], seed: number): T[] => {
  const rng = mulberry32(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const left = out[i];
    const right = out[j];
    if (left === undefined || right === undefined) {
      throw new Error("shuffle index out of range");
    }
    out[i] = right;
    out[j] = left;
  }
  return out;
};

export const runHandLabelCli = async (options: {
  readonly home: string;
  readonly labeledPath: string;
  readonly classConfigPath?: string;
  readonly repoRoot?: string | null;
  readonly idsPath?: string;
  readonly seed?: number;
}): Promise<void> => {
  const home = nodePath.resolve(options.home);
  const repoRoot =
    options.repoRoot === undefined ? gitRoot(process.cwd()) : options.repoRoot;
  refuseRepoPath(home, repoRoot);
  const config = await loadClassConfig(options.classConfigPath);
  const pending = parseJsonl(
    await readUtf8(nodePath.join(home, "data", GATE_V2_PENDING)),
    GATE_V2_PENDING
  ).map((entry, index) => asRecord(entry, `pending[${index}]`));
  const labeled = new Map(
    parseJsonl(await readUtf8(options.labeledPath), options.labeledPath).map(
      (entry, index) => {
        const row = asRecord(entry, `labeled[${index}]`);
        return [String(row.id), row] as const;
      }
    )
  );
  const wanted =
    options.idsPath === undefined
      ? null
      : new Set(await loadIdList(options.idsPath));
  const pendingTodo = pending.filter(
    (row) =>
      row.label_source === "pending" &&
      (wanted === null || wanted.has(String(row.id)))
  );
  const todo = shuffleRows(pendingTodo, options.seed ?? 1);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const votes: { id: string; label: string }[] = [];
  try {
    for (const row of todo) {
      const id = String(row.id);
      const mail = labeled.get(id) ?? {};
      const suggested = String(row.suggested_label ?? "archive");
      process.stdout.write(
        `\n${id}\nFrom: ${String(mail.from ?? "")}\nSubject: ${String(mail.subject ?? "")}\n${String(mail.snippet ?? "")}\nsuggested: ${suggested}\n[r]eply [w]ait_for_gavin [a]rchive [u]nsubscribe [enter]=confirm\n`
      );
      // oxlint-disable-next-line no-await-in-loop -- labeling is sequential by design
      const raw = await rl.question("> ");
      const key = raw.trim().toLowerCase();
      const label =
        key === ""
          ? suggested
          : (config.keys[key] ?? mapLabel(key, config, id));
      votes.push({ id, label });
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
