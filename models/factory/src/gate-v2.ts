// @effect-diagnostics asyncFunction:off -- reads private classifier homes
import { mkdir } from "node:fs/promises";
import nodePath from "node:path";

import {
  isAutoClear,
  loadClassConfig,
  mapLabel,
} from "./classifier-classes.ts";
import type { ClassConfig } from "./classifier-classes.ts";
import {
  asRecord,
  gitHead,
  gitRoot,
  parseJsonl,
  readUtf8,
  refuseRepoPath,
  sha256Hex,
  writePrivate,
  writePrivateNew,
} from "./io.ts";
import { eraOf, shuffleRows } from "./stats.ts";
import type { ClassifierLabel, Era } from "./stats.ts";

export const GATE_V2_IDS = "gate_ids_v2.json";
export const GATE_V2_FROZEN = "gate_v2_frozen.jsonl";
export const GATE_V2_PENDING = "gate_v2_pending.jsonl";
export const GATE_V2_HAND = "gate_v2_hand_labels.jsonl";
export const GATE_V2_SLICES = "gate_v2_slices";
export const TRAIN_EXCLUDING_GATE_V2 = "train_excluding_gate_v2.jsonl";
export const STREAM_SAMPLE = 300;
export const MIN_REPLY = STREAM_SAMPLE;
export const GATE_V2_REPLY_SLICE = "gate_v2_reply_slice.jsonl";
export const GATE_V2_META = "gate_v2_meta.json";
const RECENT_MS = 90 * 24 * 60 * 60 * 1000;

export interface FilterList {
  readonly senders: readonly string[];
  readonly patterns: readonly string[];
}

export interface GateRow {
  readonly id: string;
  readonly thread: string;
  readonly label: ClassifierLabel;
  readonly d: number;
  readonly era: Era;
  readonly filter_archive: boolean;
  readonly filter_handled: boolean;
  readonly govdash: boolean;
  readonly suggested_label: ClassifierLabel;
  readonly label_source: "behavior" | "hand" | "pending";
  readonly from: string;
  readonly subject: string;
  readonly snippet: string;
}

export interface GateSlice {
  readonly name: string;
  readonly ids: readonly string[];
  readonly sha256: string;
  readonly source_commit: string;
  readonly counts: Readonly<Record<ClassifierLabel, number>>;
}

export interface GateV2Manifest {
  readonly version: "v2";
  readonly frozen: {
    readonly ids: readonly string[];
    readonly sha256: string;
    readonly counts: Readonly<Record<ClassifierLabel, number>>;
    readonly era_reply: Readonly<Record<Era, number>>;
  };
  readonly slices: readonly GateSlice[];
  readonly ids: readonly string[];
  readonly counts: Readonly<Record<ClassifierLabel, number>>;
  readonly source_commit: string;
  readonly sha256: string;
  readonly v1_gate: string;
  readonly min_reply: number;
  readonly seed: number;
  readonly split: "thread";
  readonly train_excluding_gate_v2: string | null;
  readonly pending: boolean;
  readonly class_config: string;
}

interface LabeledRow {
  readonly id: string;
  readonly thread: string;
  readonly label: string;
  readonly d: number;
  readonly from: string;
  readonly subject: string;
  readonly snippet: string;
  readonly lu: boolean;
  readonly govdash: boolean;
  readonly filter_handled: boolean;
}

const senderKey = (from: string): string => {
  const angled = from.includes("<") && from.includes(">");
  const raw = angled
    ? from.slice(from.lastIndexOf("<") + 1).split(">", 1)[0]
    : from;
  return (raw ?? from).trim().toLowerCase();
};

export const matchesFilter = (from: string, filters: FilterList): boolean => {
  const hay = `${from} ${senderKey(from)}`.toLowerCase();
  return (
    filters.senders.some((sender) => hay.includes(sender.toLowerCase())) ||
    filters.patterns.some((pattern) => hay.includes(pattern.toLowerCase()))
  );
};

export const loadFilterList = async (
  path: string | undefined
): Promise<FilterList> => {
  if (path === undefined) {
    return { patterns: [], senders: [] };
  }
  const raw = JSON.parse(await readUtf8(path)) as unknown;
  if (Array.isArray(raw)) {
    return { patterns: [], senders: raw.map(String) };
  }
  const record = asRecord(raw, path);
  return {
    patterns: Array.isArray(record.patterns) ? record.patterns.map(String) : [],
    senders: Array.isArray(record.senders) ? record.senders.map(String) : [],
  };
};

const loadLabeled = async (path: string): Promise<LabeledRow[]> => {
  const rows = parseJsonl(await readUtf8(path), path);
  const out: LabeledRow[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rows.length; i += 1) {
    const row = asRecord(rows[i], `${path}[${i}]`);
    if (typeof row.id !== "string" || row.id.length === 0) {
      throw new Error(`${path}[${i}]: missing id`);
    }
    if (typeof row.label !== "string") {
      throw new TypeError(`${path}[${i}]: missing label`);
    }
    const tags = Array.isArray(row.tags) ? row.tags.map(String) : [];
    if (seen.has(row.id)) {
      throw new Error(`${path}: duplicate id`);
    }
    seen.add(row.id);
    const thread =
      typeof row.t === "string" && row.t.length > 0 ? row.t : row.id;
    const date = typeof row.d === "number" ? row.d : Number(row.d ?? 0);
    if (!Number.isFinite(date)) {
      throw new TypeError(`${path}[${i}]: missing date`);
    }
    out.push({
      d: date,
      filter_handled:
        row.filter_handled === true ||
        row["filter-handled"] === true ||
        row.filter_handled === 1,
      from: typeof row.from === "string" ? row.from : "",
      govdash:
        row.govdash === true ||
        row.tag === "govdash" ||
        tags.includes("govdash"),
      id: row.id,
      label: row.label,
      lu: row.lu === true || row.lu === 1,
      snippet: typeof row.snippet === "string" ? row.snippet : "",
      subject: typeof row.subject === "string" ? row.subject : "",
      thread,
    });
  }
  return out;
};

const loadIds = async (path: string): Promise<Set<string>> => {
  const raw = JSON.parse(await readUtf8(path)) as unknown;
  if (Array.isArray(raw)) {
    return new Set(raw.map(String));
  }
  const record = asRecord(raw, path);
  if (!Array.isArray(record.ids) && record.frozen === undefined) {
    throw new Error(`${path}: expected { ids: [...] }`);
  }
  if (Array.isArray(record.ids)) {
    return new Set(record.ids.map(String));
  }
  const frozen = asRecord(record.frozen, `${path}.frozen`);
  if (!Array.isArray(frozen.ids)) {
    throw new TypeError(`${path}: expected frozen ids`);
  }
  return new Set(frozen.ids.map(String));
};

const loadTrainIds = async (path: string): Promise<Set<string>> => {
  const ids = new Set<string>();
  for (const [index, entry] of parseJsonl(
    await readUtf8(path),
    path
  ).entries()) {
    const row = asRecord(entry, `${path}[${index}]`);
    if (typeof row.id !== "string" || row.id.length === 0) {
      throw new Error(`${path}[${index}]: missing id`);
    }
    ids.add(row.id);
  }
  return ids;
};

const isReplySource = (label: string): boolean =>
  label === "reply" || label === "respond";

const countLabels = (
  rows: readonly { label: ClassifierLabel }[],
  labels: readonly string[]
): Record<string, number> =>
  Object.fromEntries(
    labels.map((label) => [
      label,
      rows.filter((row) => row.label === label).length,
    ])
  );

const eraReply = (rows: readonly GateRow[]): Record<Era, number> => ({
  "2025-to-2026-09-14": rows.filter(
    (row) => row.label === "reply" && row.era === "2025-to-2026-09-14"
  ).length,
  "from-2026-09-15": rows.filter(
    (row) => row.label === "reply" && row.era === "from-2026-09-15"
  ).length,
  "pre-2025": rows.filter(
    (row) => row.label === "reply" && row.era === "pre-2025"
  ).length,
});

export const unsubscribeCandidates = (
  rows: readonly LabeledRow[],
  minMessages: number
): Set<string> => {
  const bySender = new Map<string, LabeledRow[]>();
  for (const row of rows) {
    const key = senderKey(row.from);
    const list = bySender.get(key) ?? [];
    list.push(row);
    bySender.set(key, list);
  }
  const ids = new Set<string>();
  for (const group of bySender.values()) {
    const engaged = group.some((row) => isReplySource(row.label));
    if (engaged || group.length < minMessages) {
      continue;
    }
    for (const row of group) {
      if (row.lu) {
        ids.add(row.id);
      }
    }
  }
  return ids;
};

const suggestLabel = (
  row: LabeledRow,
  unsub: ReadonlySet<string>
): ClassifierLabel => {
  if (isReplySource(row.label)) {
    return "reply";
  }
  if (unsub.has(row.id) || row.label === "unsubscribe") {
    return "unsubscribe";
  }
  if (row.label === "wait_for_gavin" || row.label === "mark-read") {
    return "wait_for_gavin";
  }
  if (row.label === "archive") {
    return "archive";
  }
  return "archive";
};

const sourceOf = (
  confirmed: ClassifierLabel | undefined,
  behavioral: boolean
): GateRow["label_source"] => {
  if (confirmed !== undefined) {
    return "hand";
  }
  if (behavioral) {
    return "behavior";
  }
  return "pending";
};

const toGateRow = (
  row: LabeledRow,
  filters: FilterList,
  unsub: ReadonlySet<string>,
  confirmed?: ClassifierLabel
): GateRow => {
  const suggested = suggestLabel(row, unsub);
  const behavioral = isReplySource(row.label);
  const label = confirmed ?? (behavioral ? "reply" : suggested);
  return {
    d: row.d,
    era: eraOf(row.d),
    filter_archive:
      isAutoClear(label, {
        autoClear: ["archive", "unsubscribe", "not-needed"],
        keys: {},
        labels: [],
        legacyMap: {},
        needsGavin: [],
        unsubscribeHeuristic: { minMessages: 5 },
      }) && matchesFilter(row.from, filters),
    filter_handled: row.filter_handled || matchesFilter(row.from, filters),
    from: row.from,
    govdash: row.govdash,
    id: row.id,
    label,
    label_source: sourceOf(confirmed, behavioral),
    snippet: row.snippet,
    subject: row.subject,
    suggested_label: suggested,
    thread: row.thread,
  };
};

const rowsDigest = (rows: readonly GateRow[]): string =>
  sha256Hex(
    rows
      .map((row) =>
        JSON.stringify({
          d: row.d,
          era: row.era,
          filter_archive: row.filter_archive,
          filter_handled: row.filter_handled,
          govdash: row.govdash,
          id: row.id,
          label: row.label,
          thread: row.thread,
        })
      )
      .join("\n")
  );

const combinedDigest = (
  frozenSha: string,
  slices: readonly GateSlice[]
): string =>
  sha256Hex(
    JSON.stringify({
      frozen: frozenSha,
      slices: slices.map((slice) => ({
        name: slice.name,
        sha256: slice.sha256,
      })),
    })
  );

const groupThreads = (
  rows: readonly LabeledRow[]
): Map<string, LabeledRow[]> => {
  const threads = new Map<string, LabeledRow[]>();
  for (const row of rows) {
    const list = threads.get(row.thread) ?? [];
    list.push(row);
    threads.set(row.thread, list);
  }
  return threads;
};

const threadTouches = (
  rows: readonly LabeledRow[],
  ids: ReadonlySet<string>
): boolean => rows.some((row) => ids.has(row.id));

const writeTrainExclusion = async (
  trainPaths: readonly string[],
  blockedThreads: ReadonlySet<string>,
  labeled: readonly LabeledRow[],
  outPath: string
): Promise<void> => {
  const threadById = new Map(labeled.map((row) => [row.id, row.thread]));
  const kept: string[] = [];
  const trainTexts = await Promise.all(
    trainPaths.map((trainPath) => readUtf8(trainPath))
  );
  for (const [pathIndex, trainPath] of trainPaths.entries()) {
    const trainText = trainTexts[pathIndex];
    if (trainText === undefined) {
      throw new Error(`missing train file ${trainPath}`);
    }
    for (const [index, entry] of parseJsonl(trainText, trainPath).entries()) {
      const row = asRecord(entry, `${trainPath}[${index}]`);
      if (typeof row.id !== "string") {
        throw new TypeError(`${trainPath}[${index}]: missing id`);
      }
      const thread =
        typeof row.t === "string" && row.t.length > 0
          ? row.t
          : (threadById.get(row.id) ?? row.id);
      if (!blockedThreads.has(thread)) {
        kept.push(JSON.stringify(entry));
      }
    }
  }
  await writePrivateNew(
    outPath,
    kept.length === 0 ? "" : `${kept.join("\n")}\n`
  );
};

const selectThreads = (options: {
  readonly labeled: readonly LabeledRow[];
  readonly v1: ReadonlySet<string>;
  readonly trainIds: ReadonlySet<string>;
  readonly seed: number;
  readonly minRespond: number;
}): {
  readonly selected: LabeledRow[];
  readonly carveFromTrain: boolean;
} => {
  const threads = groupThreads(options.labeled);
  const open: { thread: string; rows: LabeledRow[]; inTrain: boolean }[] = [];
  for (const [thread, rows] of threads) {
    if (threadTouches(rows, options.v1)) {
      continue;
    }
    open.push({
      inTrain: threadTouches(rows, options.trainIds),
      rows,
      thread,
    });
  }
  const unused = open.filter((entry) => !entry.inTrain);
  const newest = Math.max(0, ...options.labeled.map((row) => row.d), 0);
  const recentUnused = unused.filter((entry) =>
    entry.rows.some((row) => !row.filter_handled && row.d >= newest - RECENT_MS)
  );
  const unusedRecent = recentUnused.flatMap((entry) =>
    entry.rows.filter((row) => !row.filter_handled)
  ).length;
  const carveFromTrain = unusedRecent < options.minRespond;
  const pool = carveFromTrain
    ? open.filter((entry) =>
        entry.rows.some(
          (row) => !row.filter_handled && row.d >= newest - RECENT_MS
        )
      )
    : recentUnused;
  const chosen = shuffleRows(pool, options.seed);
  const selected: LabeledRow[] = [];
  const selectedThreads = new Set<string>();
  for (const entry of chosen) {
    if (
      selected.filter((row) => !row.filter_handled).length >= options.minRespond
    ) {
      break;
    }
    selected.push(...entry.rows);
    selectedThreads.add(entry.thread);
  }
  for (const entry of open) {
    if (
      !selectedThreads.has(entry.thread) &&
      entry.rows.every((row) => row.filter_handled)
    ) {
      selected.push(...entry.rows);
    }
  }
  const stream = selected.filter((row) => !row.filter_handled).length;
  if (stream < options.minRespond) {
    throw new Error(
      `gate v2 needs ≥ ${options.minRespond} recent post-filter rows on threads outside v1; found ${stream}`
    );
  }
  return {
    carveFromTrain,
    selected: selected.toSorted((left, right) =>
      left.id.localeCompare(right.id)
    ),
  };
};

export const buildReplySlice = async (options: {
  readonly home: string;
  readonly labeledPath: string;
  readonly v1GatePath: string;
  readonly trainPaths: readonly string[];
  readonly repoRoot?: string | null;
}): Promise<{ ids: readonly string[]; n: number }> => {
  const home = nodePath.resolve(options.home);
  const repoRoot =
    options.repoRoot === undefined ? gitRoot(home) : options.repoRoot;
  refuseRepoPath(home, repoRoot);
  const labeled = await loadLabeled(options.labeledPath);
  const v1 = await loadIds(options.v1GatePath);
  const trainIds = new Set<string>();
  const loadedTrain = await Promise.all(
    options.trainPaths.map((trainPath) => loadTrainIds(trainPath))
  );
  for (const ids of loadedTrain) {
    for (const id of ids) {
      trainIds.add(id);
    }
  }
  const newest = Math.max(0, ...labeled.map((row) => row.d));
  const blockedThreads = new Set<string>();
  for (const row of labeled) {
    if (v1.has(row.id) || trainIds.has(row.id)) {
      blockedThreads.add(row.thread);
    }
  }
  const frozenPath = nodePath.join(home, "data", GATE_V2_FROZEN);
  try {
    // oxlint-disable-next-line no-use-before-define -- reply slice runs after module init
    for (const row of await loadFrozenRows(frozenPath)) {
      blockedThreads.add(row.thread);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  const sliceDir = nodePath.join(home, "data", GATE_V2_SLICES);
  try {
    const { readdir } = await import("node:fs/promises");
    for (const name of await readdir(sliceDir)) {
      if (!name.endsWith(".jsonl")) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop, no-use-before-define -- slice files are few and loadFrozenRows is declared below
      for (const row of await loadFrozenRows(nodePath.join(sliceDir, name))) {
        blockedThreads.add(row.thread);
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  const rows = labeled
    .filter(
      (row) =>
        isReplySource(row.label) &&
        !row.filter_handled &&
        !blockedThreads.has(row.thread) &&
        row.d < newest - RECENT_MS
    )
    .map((row) =>
      toGateRow(row, { patterns: [], senders: [] }, new Set(), "reply")
    )
    .toSorted((left, right) => left.id.localeCompare(right.id));
  if (rows.length === 0) {
    throw new Error("historical reply slice is empty");
  }
  await writePrivateNew(
    nodePath.join(home, "data", GATE_V2_REPLY_SLICE),
    `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`
  );
  return { ids: rows.map((row) => row.id), n: rows.length };
};

// oxlint-disable-next-line complexity -- Build validates overlap, filters, and pending labels in one pass.
export const buildGateV2 = async (options: {
  readonly home: string;
  readonly labeledPath: string;
  readonly v1GatePath: string;
  readonly trainPaths: readonly string[];
  readonly filterPath?: string;
  readonly excludeFilterArchive?: boolean;
  readonly excludeFilterHandled?: boolean;
  readonly seed?: number;
  readonly minRespond?: number;
  readonly sampleSize?: number;
  readonly sourceCommit?: string;
  readonly repoRoot?: string | null;
  readonly classConfigPath?: string;
}): Promise<GateV2Manifest> => {
  const home = nodePath.resolve(options.home);
  const repoRoot =
    options.repoRoot === undefined ? gitRoot(home) : options.repoRoot;
  refuseRepoPath(home, repoRoot);
  const dataDir = nodePath.join(home, "data");
  await mkdir(dataDir, { recursive: true });
  await mkdir(nodePath.join(dataDir, GATE_V2_SLICES), { recursive: true });
  const seed = options.seed ?? 1;
  const minRespond = options.sampleSize ?? options.minRespond ?? STREAM_SAMPLE;
  const config = await loadClassConfig(options.classConfigPath);
  const filters = await loadFilterList(options.filterPath);
  const labeled = await loadLabeled(options.labeledPath);
  const unsub = unsubscribeCandidates(
    labeled,
    config.unsubscribeHeuristic.minMessages
  );
  const v1 = await loadIds(options.v1GatePath);
  const trainIds = new Set<string>();
  const loadedTrain = await Promise.all(
    options.trainPaths.map((trainPath) => loadTrainIds(trainPath))
  );
  for (const ids of loadedTrain) {
    for (const id of ids) {
      trainIds.add(id);
    }
  }

  const { selected, carveFromTrain } = selectThreads({
    labeled,
    minRespond,
    seed,
    trainIds,
    v1,
  });
  let gateRows = selected.map((row) => toGateRow(row, filters, unsub));
  if (
    options.excludeFilterArchive === true ||
    options.excludeFilterHandled === true
  ) {
    const blocked = new Set(
      gateRows
        .filter(
          (row) =>
            (options.excludeFilterArchive === true && row.filter_archive) ||
            (options.excludeFilterHandled === true && row.filter_handled)
        )
        .map((row) => row.thread)
    );
    gateRows = gateRows.filter((row) => !blocked.has(row.thread));
    const stream = gateRows.filter((row) => !row.filter_handled).length;
    if (stream < minRespond) {
      throw new Error(
        `excluding filter-handled threads dropped the post-filter sample below ${minRespond}`
      );
    }
  }

  const selectedIds = new Set(gateRows.map((row) => row.id));
  const selectedThreads = new Set(gateRows.map((row) => row.thread));
  for (const row of labeled) {
    if (selectedThreads.has(row.thread) && v1.has(row.id)) {
      throw new Error("gate v2 thread overlapped the frozen v1 gate");
    }
  }

  let trainOut: string | null = null;
  if (carveFromTrain) {
    trainOut = nodePath.join(dataDir, TRAIN_EXCLUDING_GATE_V2);
    await writeTrainExclusion(
      options.trainPaths,
      selectedThreads,
      labeled,
      trainOut
    );
    const rewritten = await loadTrainIds(trainOut);
    for (const id of selectedIds) {
      if (rewritten.has(id)) {
        throw new Error("gate v2 still overlaps the rewritten train file");
      }
    }
  } else {
    for (const row of labeled) {
      if (selectedThreads.has(row.thread) && trainIds.has(row.id)) {
        throw new Error("gate v2 thread overlapped training rows");
      }
    }
  }

  const pending = gateRows.some((row) => row.label_source === "pending");
  const sourceCommit = options.sourceCommit ?? gitHead(process.cwd());
  await writePrivate(
    nodePath.join(dataDir, GATE_V2_META),
    `${JSON.stringify(
      {
        minRespond,
        seed,
        sourceCommit,
        trainOut,
      },
      null,
      2
    )}\n`
  );
  await writePrivateNew(
    nodePath.join(dataDir, GATE_V2_PENDING),
    `${gateRows.map((row) => JSON.stringify(row)).join("\n")}\n`
  );
  if (pending) {
    const counts = countLabels(gateRows, [...config.labels]);
    return {
      class_config: "models/factory/classifier-classes.json",
      counts,
      frozen: {
        counts,
        era_reply: eraReply(gateRows),
        ids: [],
        sha256: "",
      },
      ids: gateRows.map((row) => row.id),
      min_reply: minRespond,
      pending: true,
      seed,
      sha256: "",
      slices: [],
      source_commit: sourceCommit,
      split: "thread",
      train_excluding_gate_v2:
        trainOut === null ? null : `data/${TRAIN_EXCLUDING_GATE_V2}`,
      v1_gate: "data/gate_ids.json",
      version: "v2",
    };
  }
  // oxlint-disable-next-line no-use-before-define -- freeze stays next to the pending-label writer.
  return freezeGateV2({
    config,
    dataDir,
    gateRows,
    minRespond,
    seed,
    sourceCommit,
    trainOut,
  });
};

const freezeGateV2 = async (options: {
  readonly config: ClassConfig;
  readonly dataDir: string;
  readonly gateRows: readonly GateRow[];
  readonly minRespond: number;
  readonly seed: number;
  readonly sourceCommit: string;
  readonly trainOut: string | null;
}): Promise<GateV2Manifest> => {
  if (options.gateRows.some((row) => row.label_source === "pending")) {
    throw new Error("cannot freeze gate v2 while hand labels are pending");
  }
  const frozenSha = rowsDigest(options.gateRows);
  const counts = countLabels(options.gateRows, [...options.config.labels]);
  const manifest: GateV2Manifest = {
    class_config: "models/factory/classifier-classes.json",
    counts,
    frozen: {
      counts,
      era_reply: eraReply(options.gateRows),
      ids: options.gateRows.map((row) => row.id),
      sha256: frozenSha,
    },
    ids: options.gateRows.map((row) => row.id),
    min_reply: options.minRespond,
    pending: false,
    seed: options.seed,
    sha256: combinedDigest(frozenSha, []),
    slices: [],
    source_commit: options.sourceCommit,
    split: "thread",
    train_excluding_gate_v2:
      options.trainOut === null ? null : `data/${TRAIN_EXCLUDING_GATE_V2}`,
    v1_gate: "data/gate_ids.json",
    version: "v2",
  };
  await writePrivateNew(
    nodePath.join(options.dataDir, GATE_V2_IDS),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
  await writePrivateNew(
    nodePath.join(options.dataDir, GATE_V2_FROZEN),
    `${options.gateRows.map((row) => JSON.stringify(row)).join("\n")}\n`
  );
  return manifest;
};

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

const applyLabelsToRows = (
  rows: readonly Record<string, unknown>[],
  byId: ReadonlyMap<string, string>,
  config: ClassConfig,
  context: string
): GateRow[] =>
  rows.map((row, index) => {
    if (
      typeof row.id !== "string" ||
      typeof row.thread !== "string" ||
      typeof row.d !== "number"
    ) {
      throw new TypeError(`${context}[${index}]: malformed row`);
    }
    const confirmed = byId.get(row.id);
    const behavioral = row.label_source === "behavior";
    const already =
      row.label_source === "hand" || row.label_source === "behavior";
    let label = String(row.label ?? "archive");
    if (!behavioral && confirmed !== undefined) {
      label = mapLabel(confirmed, config, row.id);
    } else if (!already && !behavioral) {
      label = String(row.suggested_label ?? row.label ?? "archive");
    }
    return {
      d: row.d,
      era: eraOf(row.d),
      filter_archive:
        row.filter_archive === true || row.filter_handled === true,
      filter_handled:
        row.filter_handled === true || row.filter_archive === true,
      from: String(row.from ?? ""),
      govdash: row.govdash === true,
      id: row.id,
      label,
      label_source: already
        ? (row.label_source as GateRow["label_source"])
        : sourceOf(confirmed, behavioral),
      snippet: String(row.snippet ?? ""),
      subject: String(row.subject ?? ""),
      suggested_label: String(row.suggested_label ?? label),
      thread: row.thread,
    };
  });

export const applyHandLabels = async (options: {
  readonly home: string;
  readonly labels: readonly { id: string; label: string }[];
  readonly classConfigPath?: string;
  readonly repoRoot?: string | null;
}): Promise<GateV2Manifest> => {
  const home = nodePath.resolve(options.home);
  const repoRoot =
    options.repoRoot === undefined ? gitRoot(home) : options.repoRoot;
  refuseRepoPath(home, repoRoot);
  const dataDir = nodePath.join(home, "data");
  const config = await loadClassConfig(options.classConfigPath);
  const previousText = await readOptional(nodePath.join(dataDir, GATE_V2_HAND));
  const previous =
    previousText === null
      ? []
      : parseJsonl(previousText, GATE_V2_HAND).map((entry, index) => {
          const row = asRecord(entry, `hand[${index}]`);
          return { id: String(row.id), label: String(row.label) };
        });
  const merged = new Map(previous.map((row) => [row.id, row.label]));
  const appended: { id: string; label: string }[] = [];
  for (const row of options.labels) {
    if (!merged.has(row.id)) {
      appended.push(row);
    }
    merged.set(row.id, row.label);
  }
  const pending = parseJsonl(
    await readUtf8(nodePath.join(dataDir, GATE_V2_PENDING)),
    GATE_V2_PENDING
  ).map((entry, index) => asRecord(entry, `pending[${index}]`));
  const gateRows = applyLabelsToRows(pending, merged, config, "pending");
  await writePrivate(
    nodePath.join(dataDir, GATE_V2_HAND),
    `${previousText ?? ""}${appended.map((row) => `${JSON.stringify(row)}\n`).join("")}`
  );
  await writePrivate(
    nodePath.join(dataDir, GATE_V2_PENDING),
    `${gateRows.map((row) => JSON.stringify(row)).join("\n")}\n`
  );

  const manifestText = await readOptional(nodePath.join(dataDir, GATE_V2_IDS));
  if (manifestText !== null) {
    const manifest = JSON.parse(manifestText) as GateV2Manifest;
    const nextSlices: GateSlice[] = [];
    for (const slice of manifest.slices) {
      const slicePath = nodePath.join(
        dataDir,
        GATE_V2_SLICES,
        `${slice.name}.jsonl`
      );
      // oxlint-disable-next-line no-await-in-loop -- slice files are few and must stay ordered
      const sliceText = await readUtf8(slicePath);
      const sliceRows = applyLabelsToRows(
        parseJsonl(sliceText, slicePath).map((entry, index) =>
          asRecord(entry, `${slice.name}[${index}]`)
        ),
        merged,
        config,
        slice.name
      );
      // oxlint-disable-next-line no-await-in-loop -- each slice is rewritten after its labels land
      await writePrivate(
        slicePath,
        `${sliceRows.map((row) => JSON.stringify(row)).join("\n")}\n`
      );
      nextSlices.push({
        ...slice,
        counts: countLabels(sliceRows, [...config.labels]),
        sha256: rowsDigest(sliceRows),
      });
    }
    if (nextSlices.length > 0) {
      await writePrivate(
        nodePath.join(dataDir, GATE_V2_IDS),
        `${JSON.stringify(
          {
            ...manifest,
            sha256: combinedDigest(manifest.frozen.sha256, nextSlices),
            slices: nextSlices,
          },
          null,
          2
        )}\n`
      );
    }
  }

  const frozenManifest = await readOptional(
    nodePath.join(dataDir, GATE_V2_IDS)
  );
  if (frozenManifest !== null) {
    return JSON.parse(frozenManifest) as GateV2Manifest;
  }

  if (gateRows.some((row) => row.label_source === "pending")) {
    const counts = countLabels(gateRows, [...config.labels]);
    return {
      class_config: "models/factory/classifier-classes.json",
      counts,
      frozen: { counts, era_reply: eraReply(gateRows), ids: [], sha256: "" },
      ids: gateRows.map((row) => row.id),
      min_reply: MIN_REPLY,
      pending: true,
      seed: 1,
      sha256: "",
      slices: [],
      source_commit: gitHead(process.cwd()),
      split: "thread",
      train_excluding_gate_v2: null,
      v1_gate: "data/gate_ids.json",
      version: "v2",
    };
  }

  const metaText = await readOptional(nodePath.join(dataDir, GATE_V2_META));
  const meta =
    metaText === null
      ? {
          minRespond: MIN_REPLY,
          seed: 1,
          sourceCommit: gitHead(process.cwd()),
          trainOut: null as string | null,
        }
      : (JSON.parse(metaText) as {
          minRespond: number;
          seed: number;
          sourceCommit: string;
          trainOut: string | null;
        });
  // oxlint-disable-next-line no-use-before-define -- freeze stays next to the pending-label writer.
  return freezeGateV2({
    config,
    dataDir,
    gateRows,
    minRespond: meta.minRespond,
    seed: meta.seed,
    sourceCommit: meta.sourceCommit,
    trainOut: meta.trainOut,
  });
};

const loadFrozenRows = async (path: string): Promise<GateRow[]> => {
  const rows = parseJsonl(await readUtf8(path), path);
  return rows.map((entry, index) => {
    const row = asRecord(entry, `${path}[${index}]`);
    if (
      typeof row.id !== "string" ||
      typeof row.thread !== "string" ||
      typeof row.label !== "string" ||
      typeof row.d !== "number"
    ) {
      throw new TypeError(`${path}[${index}]: malformed frozen row`);
    }
    return {
      d: row.d,
      era: eraOf(row.d),
      filter_archive:
        row.filter_archive === true || row.filter_handled === true,
      filter_handled:
        row.filter_handled === true || row.filter_archive === true,
      from: String(row.from ?? ""),
      govdash: row.govdash === true,
      id: row.id,
      label: String(row.label),
      label_source:
        row.label_source === "hand" ||
        row.label_source === "behavior" ||
        row.label_source === "pending"
          ? row.label_source
          : "hand",
      snippet: String(row.snippet ?? ""),
      subject: String(row.subject ?? ""),
      suggested_label: String(row.suggested_label ?? row.label),
      thread: row.thread,
    };
  });
};

export const appendGateV2Slice = async (options: {
  readonly home: string;
  readonly labeledPath: string;
  readonly sliceName: string;
  readonly v1GatePath: string;
  readonly trainPaths: readonly string[];
  readonly filterPath?: string;
  readonly sourceCommit?: string;
  readonly repoRoot?: string | null;
}): Promise<GateV2Manifest> => {
  const home = nodePath.resolve(options.home);
  const repoRoot =
    options.repoRoot === undefined ? gitRoot(home) : options.repoRoot;
  refuseRepoPath(home, repoRoot);
  if (!/^[a-z0-9][a-z0-9._-]*$/u.test(options.sliceName)) {
    throw new Error("slice name must be a simple lowercase token");
  }
  const dataDir = nodePath.join(home, "data");
  const manifestPath = nodePath.join(dataDir, GATE_V2_IDS);
  const frozenPath = nodePath.join(dataDir, GATE_V2_FROZEN);
  const manifest = JSON.parse(await readUtf8(manifestPath)) as GateV2Manifest;
  const frozenRows = await loadFrozenRows(frozenPath);
  if (rowsDigest(frozenRows) !== manifest.frozen.sha256) {
    throw new Error("frozen gate v2 rows no longer match their sha256");
  }
  if (manifest.slices.some((slice) => slice.name === options.sliceName)) {
    throw new Error(`slice ${options.sliceName} already exists`);
  }

  const filters = await loadFilterList(options.filterPath);
  const labeled = await loadLabeled(options.labeledPath);
  const v1 = await loadIds(options.v1GatePath);
  const trainIds = new Set<string>();
  const loadedTrain = await Promise.all(
    options.trainPaths.map((trainPath) => loadTrainIds(trainPath))
  );
  for (const ids of loadedTrain) {
    for (const id of ids) {
      trainIds.add(id);
    }
  }
  const blockedIds = new Set([...manifest.ids, ...v1, ...trainIds]);
  const blockedThreads = new Set(frozenRows.map((row) => row.thread));
  const existingSlices = await Promise.all(
    manifest.slices.map((slice) =>
      loadFrozenRows(
        nodePath.join(dataDir, GATE_V2_SLICES, `${slice.name}.jsonl`)
      )
    )
  );
  for (const sliceRows of existingSlices) {
    for (const row of sliceRows) {
      blockedThreads.add(row.thread);
    }
  }
  for (const row of labeled) {
    if (
      v1.has(row.id) ||
      trainIds.has(row.id) ||
      manifest.ids.includes(row.id)
    ) {
      blockedThreads.add(row.thread);
    }
  }

  const sliceRows = labeled
    .filter((row) => !blockedIds.has(row.id) && !blockedThreads.has(row.thread))
    .map((row) => toGateRow(row, filters, unsubscribeCandidates(labeled, 5)))
    .toSorted((left, right) => left.id.localeCompare(right.id));
  if (sliceRows.length === 0) {
    throw new Error("prospective slice is empty after overlap checks");
  }

  const slice: GateSlice = {
    counts: countLabels(sliceRows, [
      "reply",
      "wait_for_gavin",
      "archive",
      "unsubscribe",
    ]),
    ids: sliceRows.map((row) => row.id),
    name: options.sliceName,
    sha256: rowsDigest(sliceRows),
    source_commit: options.sourceCommit ?? gitHead(process.cwd()),
  };
  await mkdir(nodePath.join(dataDir, GATE_V2_SLICES), { recursive: true });
  await writePrivateNew(
    nodePath.join(dataDir, GATE_V2_SLICES, `${options.sliceName}.jsonl`),
    `${sliceRows.map((row) => JSON.stringify(row)).join("\n")}\n`
  );

  const slices = [...manifest.slices, slice];
  const ids = [...manifest.frozen.ids, ...slices.flatMap((entry) => entry.ids)];
  const appendedRows = await Promise.all(
    slices.map((entry) =>
      loadFrozenRows(
        nodePath.join(dataDir, GATE_V2_SLICES, `${entry.name}.jsonl`)
      )
    )
  );
  const allRows = [...frozenRows, ...appendedRows.flat()];
  const next: GateV2Manifest = {
    ...manifest,
    counts: countLabels(allRows, [
      "reply",
      "wait_for_gavin",
      "archive",
      "unsubscribe",
    ]),
    ids,
    sha256: combinedDigest(manifest.frozen.sha256, slices),
    slices,
  };
  await writePrivateNew(
    `${manifestPath}.${slice.sha256.slice(0, 12)}`,
    `${JSON.stringify(manifest, null, 2)}\n`
  );
  await writePrivate(manifestPath, `${JSON.stringify(next, null, 2)}\n`);
  if (rowsDigest(await loadFrozenRows(frozenPath)) !== manifest.frozen.sha256) {
    throw new Error("append mutated frozen gate rows");
  }
  return next;
};
