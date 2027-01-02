// @effect-diagnostics asyncFunction:off -- reads private prediction files
import {
  loadClassConfig,
  looksLegacy,
  mapLabel,
} from "./classifier-classes.ts";
import { asRecord, parseJsonl, readUtf8 } from "./io.ts";
import {
  alignPredictions,
  classificationReport,
  ERAS,
  eraOf,
  inboxZeroReport,
  pairedBootstrap,
} from "./stats.ts";
import type { ClassifierLabel, PredictionRow } from "./stats.ts";

export const parsePredictionRows = (
  text: string,
  path: string,
  map: (value: string, context: string) => string
): PredictionRow[] => {
  const trimmed = text.trim();
  const raw = trimmed.startsWith("[")
    ? (JSON.parse(trimmed) as unknown)
    : parseJsonl(text, path);
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`${path}: expected a non-empty prediction list`);
  }
  return raw.map((entry, index) => {
    const row = asRecord(entry, `${path}[${index}]`);
    if (typeof row.id !== "string" || row.id.length === 0) {
      throw new Error(`${path}[${index}]: missing id`);
    }
    if (typeof row.y_true !== "string" || typeof row.y_pred !== "string") {
      throw new TypeError(`${path}[${index}]: missing y_true or y_pred`);
    }
    const date = typeof row.d === "number" ? row.d : undefined;
    return {
      id: row.id,
      y_pred: map(row.y_pred, `${path}[${index}].y_pred`),
      y_true: map(row.y_true, `${path}[${index}].y_true`),
      ...(date === undefined ? {} : { d: date, era: eraOf(date) }),
      ...(typeof row.thread === "string" ? { thread: row.thread } : {}),
      ...(row.filter_handled === true || row.filter_archive === true
        ? { filter_handled: true }
        : {}),
      ...(row.govdash === true ? { govdash: true } : {}),
      ...(typeof row.p_needs_gavin === "number"
        ? { p_needs_gavin: row.p_needs_gavin }
        : {}),
    };
  });
};

const sliceReport = (
  rows: readonly PredictionRow[],
  yPredA: readonly ClassifierLabel[],
  yPredB: readonly ClassifierLabel[],
  scoresB: readonly (number | undefined)[],
  labels: readonly ClassifierLabel[],
  needsGavin: readonly string[],
  autoClear: readonly string[],
  nBoot: number,
  seed: number
) => {
  if (rows.length === 0) {
    return null;
  }
  const yTrue = rows.map((row) => row.y_true);
  const always = yTrue.map(() => "archive" as const);
  return {
    a: classificationReport(yTrue, yPredA, labels),
    aInbox: inboxZeroReport({
      autoClear,
      needsGavin,
      scores: rows.map((row) => row.p_needs_gavin),
      yPred: yPredA,
      yTrue,
    }),
    aMinusAlwaysArchive: pairedBootstrap({
      labels,
      nBoot,
      seed,
      yPredA,
      yPredB: always,
      yTrue,
      ...(rows.every((row) => typeof row.thread === "string")
        ? { threads: rows.map((row) => row.thread ?? row.id) }
        : {}),
    }).deltas,
    aMinusB: pairedBootstrap({
      labels,
      nBoot,
      seed,
      yPredA,
      yPredB,
      yTrue,
      ...(rows.every((row) => typeof row.thread === "string")
        ? { threads: rows.map((row) => row.thread ?? row.id) }
        : {}),
    }).deltas,
    alwaysArchive: classificationReport(yTrue, always, labels),
    b: classificationReport(yTrue, yPredB, labels),
    bInbox: inboxZeroReport({
      autoClear,
      needsGavin,
      scores: scoresB,
      yPred: yPredB,
      yTrue,
    }),
    n: rows.length,
  };
};

export const comparePredictionFiles = async (options: {
  readonly pathA: string;
  readonly pathB: string;
  readonly nBoot?: number;
  readonly seed?: number;
  readonly excludeFilterArchive?: boolean;
  readonly excludeFilterHandled?: boolean;
  readonly classConfigPath?: string;
  readonly replyPathA?: string;
  readonly replyPathB?: string;
}): Promise<Record<string, unknown>> => {
  const config = await loadClassConfig(options.classConfigPath);
  const textA = await readUtf8(options.pathA);
  const textB = await readUtf8(options.pathB);
  const rawLabels = (text: string, path: string): string[] => {
    const trimmed = text.trim();
    const raw = trimmed.startsWith("[")
      ? (JSON.parse(trimmed) as unknown)
      : parseJsonl(text, path);
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.flatMap((entry) => {
      if (entry === null || typeof entry !== "object") {
        return [];
      }
      const row = entry as { y_pred?: unknown; y_true?: unknown };
      return [row.y_pred, row.y_true].filter(
        (value): value is string => typeof value === "string"
      );
    });
  };
  const left = parsePredictionRows(textA, options.pathA, (value, context) =>
    mapLabel(
      value,
      config,
      context,
      looksLegacy(rawLabels(textA, options.pathA))
    )
  );
  const right = parsePredictionRows(textB, options.pathB, (value, context) =>
    mapLabel(
      value,
      config,
      context,
      looksLegacy(rawLabels(textB, options.pathB))
    )
  );
  const aligned = alignPredictions(left, right);
  const labels = [...config.labels, "not-needed"];
  const nBoot = options.nBoot ?? 10_000;
  const seed = options.seed ?? 1;

  const kept: {
    row: PredictionRow;
    predA: ClassifierLabel;
    predB: ClassifierLabel;
    scoreB: number | undefined;
  }[] = [];
  for (let i = 0; i < aligned.rows.length; i += 1) {
    const row = aligned.rows[i];
    const rowB = aligned.rowsB[i];
    const predA = aligned.yPredA[i];
    const predB = aligned.yPredB[i];
    if (
      row === undefined ||
      rowB === undefined ||
      predA === undefined ||
      predB === undefined
    ) {
      throw new Error("aligned prediction row missing");
    }
    if (
      (options.excludeFilterArchive === true ||
        options.excludeFilterHandled === true) &&
      row.filter_handled === true
    ) {
      continue;
    }
    kept.push({ predA, predB, row, scoreB: rowB.p_needs_gavin });
  }
  if (kept.length === 0) {
    throw new Error("no rows left after dropping filter-handled rows");
  }
  const inbox = kept.filter((entry) => entry.row.filter_handled !== true);

  const reportFor = (slice: typeof kept) =>
    sliceReport(
      slice.map((entry) => entry.row),
      slice.map((entry) => entry.predA),
      slice.map((entry) => entry.predB),
      slice.map((entry) => entry.scoreB),
      labels,
      config.needsGavin,
      config.autoClear,
      nBoot,
      seed
    );

  const byEra: Record<string, unknown> = {};
  for (const era of ERAS) {
    byEra[era] = reportFor(inbox.filter((entry) => entry.row.era === era));
  }
  return {
    allRows: reportFor(kept),
    byEra,
    excludeFilterArchive: options.excludeFilterArchive === true,
    excludeFilterHandled: options.excludeFilterHandled === true,
    filterHandled: reportFor(
      kept.filter((entry) => entry.row.filter_handled === true)
    ),
    govdash: reportFor(inbox.filter((entry) => entry.row.govdash === true)),
    labels,
    n: inbox.length,
    operatingPopulation: "post-filter-inbox",
    overall: reportFor(inbox),
    replyRecallStandsInForStream: false,
    replySlice:
      options.replyPathA === undefined || options.replyPathB === undefined
        ? null
        : await comparePredictionFiles({
            pathA: options.replyPathA,
            pathB: options.replyPathB,
            ...(options.classConfigPath === undefined
              ? {}
              : { classConfigPath: options.classConfigPath }),
            ...(options.nBoot === undefined ? {} : { nBoot: options.nBoot }),
            ...(options.seed === undefined ? {} : { seed: options.seed }),
          }),
    withoutFilterHandled: reportFor(
      inbox.filter((entry) => entry.row.filter_handled !== true)
    ),
    withoutGovdash: reportFor(
      inbox.filter((entry) => entry.row.govdash !== true)
    ),
  };
};
