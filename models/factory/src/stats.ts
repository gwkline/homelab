import { wilsonInterval } from "./eval.ts";
import type { ConfidenceInterval } from "./eval.ts";

export type { ConfidenceInterval } from "./eval.ts";

export const CLASSIFIER_LABELS = [
  "reply",
  "wait_for_gavin",
  "archive",
  "unsubscribe",
  "not-needed",
] as const;
export type ClassifierLabel = string;

export const ERA_PRE_2025_MS = Date.UTC(2025, 0, 1);
// 2026-09-15T00:00:00Z, the standing classifier cutoff.
export const ERA_CUTOFF_MS = 1_789_435_200_000;
export const ERAS = [
  "pre-2025",
  "2025-to-2026-09-14",
  "from-2026-09-15",
] as const;
export type Era = (typeof ERAS)[number];

export const eraOf = (ms: number): Era => {
  if (ms < ERA_PRE_2025_MS) {
    return "pre-2025";
  }
  if (ms < ERA_CUTOFF_MS) {
    return "2025-to-2026-09-14";
  }
  return "from-2026-09-15";
};

export interface ClassMetrics {
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  readonly support: number;
}

export interface ClassificationReport {
  readonly accuracy: number;
  readonly n: number;
  readonly labels: readonly ClassifierLabel[];
  readonly byClass: Readonly<Partial<Record<ClassifierLabel, ClassMetrics>>>;
}

export interface Interval {
  readonly estimate: number;
  readonly lower: number;
  readonly upper: number;
}

export interface PairedDelta {
  readonly delta: number;
  readonly lower: number;
  readonly upper: number;
  readonly excludesZero: boolean;
}

export interface PredictionRow {
  readonly id: string;
  readonly y_true: ClassifierLabel;
  readonly y_pred: ClassifierLabel;
  readonly d?: number;
  readonly era?: Era;
  readonly thread?: string;
  readonly filter_handled?: boolean;
  readonly govdash?: boolean;
  readonly p_needs_gavin?: number;
}

const f1 = (precision: number, recall: number): number =>
  precision + recall === 0
    ? 0
    : (2 * precision * recall) / (precision + recall);

export const classificationReport = (
  yTrue: readonly ClassifierLabel[],
  yPred: readonly ClassifierLabel[],
  labels: readonly ClassifierLabel[] = CLASSIFIER_LABELS
): ClassificationReport => {
  if (yTrue.length === 0 || yTrue.length !== yPred.length) {
    throw new Error("classification report needs aligned non-empty labels");
  }
  const byClass: Partial<Record<ClassifierLabel, ClassMetrics>> = {};
  for (const label of labels) {
    let tp = 0;
    let fp = 0;
    let support = 0;
    for (let i = 0; i < yTrue.length; i += 1) {
      const truth = yTrue[i];
      const pred = yPred[i];
      if (truth === label) {
        support += 1;
      }
      if (pred === label && truth === label) {
        tp += 1;
      } else if (pred === label) {
        fp += 1;
      }
    }
    const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
    const recall = support === 0 ? 0 : tp / support;
    byClass[label] = { f1: f1(precision, recall), precision, recall, support };
  }
  let correct = 0;
  for (let i = 0; i < yTrue.length; i += 1) {
    if (yTrue[i] === yPred[i]) {
      correct += 1;
    }
  }
  return {
    accuracy: correct / yTrue.length,
    byClass,
    labels,
    n: yTrue.length,
  };
};

/* oxlint-disable no-bitwise -- mulberry32 is a bitwise PRNG by definition. */
export const mulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state += 0x6d_2b_79_f5;
    let next = Math.imul(state ^ (state >>> 15), 1 | state);
    next ^= next + Math.imul(next ^ (next >>> 7), 61 | next);
    return ((next ^ (next >>> 14)) >>> 0) / 4_294_967_296;
  };
};
/* oxlint-enable no-bitwise */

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

const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) {
    throw new Error("percentile of empty sample");
  }
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(p * sorted.length) - 1)
  );
  const value = sorted[index];
  if (value === undefined) {
    throw new Error("percentile index out of range");
  }
  return value;
};

const metricValue = (report: ClassificationReport, metric: string): number => {
  if (metric === "accuracy") {
    return report.accuracy;
  }
  const [label, field] = metric.split(".");
  if (
    label !== undefined &&
    label.length > 0 &&
    (field === "precision" || field === "recall" || field === "f1")
  ) {
    const row = report.byClass[label];
    return row === undefined ? 0 : row[field];
  }
  throw new Error(`unknown metric ${metric}`);
};

export const pairedMetricsFor = (
  labels: readonly ClassifierLabel[]
): readonly string[] => [
  "accuracy",
  ...labels.flatMap((label) => [
    `${label}.precision`,
    `${label}.recall`,
    `${label}.f1`,
  ]),
];

// oxlint-disable-next-line complexity -- One resample loop computes every paired metric.
export const pairedBootstrap = (options: {
  readonly yTrue: readonly ClassifierLabel[];
  readonly yPredA: readonly ClassifierLabel[];
  readonly yPredB: readonly ClassifierLabel[];
  readonly nBoot?: number;
  readonly seed?: number;
  readonly alpha?: number;
  readonly labels?: readonly ClassifierLabel[];
  readonly threads?: readonly string[];
}): {
  readonly a: ClassificationReport;
  readonly b: ClassificationReport;
  readonly deltas: Readonly<Record<string, PairedDelta>>;
} => {
  const { yTrue, yPredA, yPredB } = options;
  const labels = options.labels ?? CLASSIFIER_LABELS;
  const metrics = pairedMetricsFor(labels);
  const nBoot = options.nBoot ?? 10_000;
  const seed = options.seed ?? 1;
  const alpha = options.alpha ?? 0.05;
  if (
    yTrue.length === 0 ||
    yTrue.length !== yPredA.length ||
    yTrue.length !== yPredB.length
  ) {
    throw new Error("paired bootstrap needs aligned non-empty rows");
  }
  if (!Number.isSafeInteger(nBoot) || nBoot < 100) {
    throw new Error("paired bootstrap needs at least 100 resamples");
  }
  const a = classificationReport(yTrue, yPredA, labels);
  const b = classificationReport(yTrue, yPredB, labels);
  const rng = mulberry32(seed);
  const samples: Record<string, number[]> = {};
  for (const metric of metrics) {
    samples[metric] = [];
  }
  const n = yTrue.length;
  const { threads } = options;
  const clusters =
    threads === undefined || threads.length !== n
      ? null
      : [...new Set(threads)].map((thread) =>
          threads.flatMap((value, index) => (value === thread ? [index] : []))
        );
  for (let boot = 0; boot < nBoot; boot += 1) {
    const truth: ClassifierLabel[] = [];
    const predA: ClassifierLabel[] = [];
    const predB: ClassifierLabel[] = [];
    const draws = clusters === null ? n : clusters.length;
    for (let i = 0; i < draws; i += 1) {
      const indexes =
        clusters === null
          ? [Math.floor(rng() * n)]
          : (clusters[Math.floor(rng() * clusters.length)] ?? []);
      for (const index of indexes) {
        const rowTrue = yTrue[index];
        const rowA = yPredA[index];
        const rowB = yPredB[index];
        if (rowTrue === undefined || rowA === undefined || rowB === undefined) {
          throw new Error("bootstrap index out of range");
        }
        truth.push(rowTrue);
        predA.push(rowA);
        predB.push(rowB);
      }
    }
    const reportA = classificationReport(truth, predA, labels);
    const reportB = classificationReport(truth, predB, labels);
    for (const metric of metrics) {
      samples[metric]?.push(
        metricValue(reportA, metric) - metricValue(reportB, metric)
      );
    }
  }
  const deltas: Record<string, PairedDelta> = {};
  for (const metric of metrics) {
    const values = samples[metric] ?? [];
    values.sort((left, right) => left - right);
    const lower = percentile(values, alpha / 2);
    const upper = percentile(values, 1 - alpha / 2);
    const delta = metricValue(a, metric) - metricValue(b, metric);
    deltas[metric] = {
      delta,
      excludesZero: lower > 0 || upper < 0,
      lower,
      upper,
    };
  }
  return { a, b, deltas };
};

export const alignPredictions = (
  left: readonly PredictionRow[],
  right: readonly PredictionRow[]
): {
  readonly ids: readonly string[];
  readonly yTrue: readonly ClassifierLabel[];
  readonly yPredA: readonly ClassifierLabel[];
  readonly yPredB: readonly ClassifierLabel[];
  readonly rows: readonly PredictionRow[];
  readonly rowsB: readonly PredictionRow[];
} => {
  if (left.length === 0 || right.length === 0) {
    throw new Error("prediction files are empty");
  }
  const rightById = new Map(right.map((row) => [row.id, row]));
  if (rightById.size !== right.length) {
    throw new Error("duplicate ids in second prediction file");
  }
  const ids: string[] = [];
  const yTrue: ClassifierLabel[] = [];
  const yPredA: ClassifierLabel[] = [];
  const yPredB: ClassifierLabel[] = [];
  const rowsB: PredictionRow[] = [];
  const seen = new Set<string>();
  for (const row of left) {
    if (seen.has(row.id)) {
      throw new Error("duplicate ids in first prediction file");
    }
    seen.add(row.id);
    const other = rightById.get(row.id);
    if (other === undefined) {
      throw new Error(`id ${row.id} missing from second prediction file`);
    }
    if (row.y_true !== other.y_true) {
      throw new Error(`label mismatch on id ${row.id}`);
    }
    ids.push(row.id);
    yTrue.push(row.y_true);
    yPredA.push(row.y_pred);
    yPredB.push(other.y_pred);
    rowsB.push(other);
  }
  if (seen.size !== rightById.size) {
    throw new Error("prediction files do not cover the same ids");
  }
  return {
    ids,
    rows: left.filter((row) => seen.has(row.id)),
    rowsB,
    yPredA,
    yPredB,
    yTrue,
  };
};

const logFactorial = (n: number): number => {
  let sum = 0;
  for (let i = 2; i <= n; i += 1) {
    sum += Math.log(i);
  }
  return sum;
};

const binomialPmf = (k: number, n: number, p: number): number => {
  if (k < 0 || k > n) {
    return 0;
  }
  if (p <= 0) {
    return k === 0 ? 1 : 0;
  }
  if (p >= 1) {
    return k === n ? 1 : 0;
  }
  return Math.exp(
    logFactorial(n) -
      logFactorial(k) -
      logFactorial(n - k) +
      k * Math.log(p) +
      (n - k) * Math.log(1 - p)
  );
};

export const binomialSf = (k: number, n: number, p: number): number => {
  let sum = 0;
  for (let i = k; i <= n; i += 1) {
    sum += binomialPmf(i, n, p);
  }
  return Math.min(1, sum);
};

export const decidedVotesForPower = (
  trueRate: number,
  power = 0.8,
  alpha = 0.025,
  maxN = 400
): number => {
  if (!(trueRate > 0.5 && trueRate < 1)) {
    throw new Error("true win rate must be between 0.5 and 1");
  }
  for (let n = 1; n <= maxN; n += 1) {
    let critical: number | null = null;
    for (let wins = 0; wins <= n; wins += 1) {
      if (binomialSf(wins, n, 0.5) <= alpha) {
        critical = wins;
        break;
      }
    }
    if (critical === null) {
      continue;
    }
    if (binomialSf(critical, n, trueRate) >= power) {
      return n;
    }
  }
  throw new Error(`no sample size ≤ ${maxN} reaches the requested power`);
};

export const winRateReport = (options: {
  readonly wins: number;
  readonly losses: number;
  readonly ties: number;
  readonly minDecided: number;
  readonly targetWinRate: number;
}): {
  readonly decided: number;
  readonly wins: number;
  readonly losses: number;
  readonly ties: number;
  readonly winRate: number | null;
  readonly interval: ConfidenceInterval | null;
  readonly votesNeededForTarget: number;
  readonly votesNeededForPower70: number;
  readonly votesNeededForPower65: number;
  readonly reachedMinDecided: boolean;
  readonly reachedTarget: boolean;
} => {
  const decided = options.wins + options.losses;
  const interval = decided === 0 ? null : wilsonInterval(options.wins, decided);
  const winRate = decided === 0 ? null : options.wins / decided;
  const votesNeededForPower70 = decidedVotesForPower(0.7);
  const votesNeededForPower65 = decidedVotesForPower(0.65);
  return {
    decided,
    interval,
    losses: options.losses,
    reachedMinDecided: decided >= options.minDecided,
    reachedTarget:
      interval !== null &&
      interval.lower >= options.targetWinRate &&
      decided >= options.minDecided,
    ties: options.ties,
    votesNeededForPower65: Math.max(0, votesNeededForPower65 - decided),
    votesNeededForPower70: Math.max(0, votesNeededForPower70 - decided),
    votesNeededForTarget: Math.max(0, options.minDecided - decided),
    winRate,
    wins: options.wins,
  };
};

export const detectionReport = (options: {
  readonly correct: number;
  readonly n: number;
  readonly maxAccuracy: number;
}): {
  readonly n: number;
  readonly accuracy: number | null;
  readonly interval: ConfidenceInterval | null;
  readonly atOrBelowMax: boolean;
} => {
  const interval =
    options.n === 0 ? null : wilsonInterval(options.correct, options.n);
  const accuracy = options.n === 0 ? null : options.correct / options.n;
  return {
    accuracy,
    atOrBelowMax: interval !== null && interval.upper <= options.maxAccuracy,
    interval,
    n: options.n,
  };
};

export const keepRateReport = (options: {
  readonly keep: number;
  readonly n: number;
  readonly minKeepRate: number;
}): {
  readonly n: number;
  readonly keepRate: number | null;
  readonly interval: ConfidenceInterval | null;
  readonly reachedTarget: boolean;
} => {
  const interval =
    options.n === 0 ? null : wilsonInterval(options.keep, options.n);
  const keepRate = options.n === 0 ? null : options.keep / options.n;
  return {
    interval,
    keepRate,
    n: options.n,
    reachedTarget: interval !== null && interval.lower >= options.minKeepRate,
  };
};

export const needsGavinRecall = (
  yTrue: readonly string[],
  yPred: readonly string[],
  needsGavin: readonly string[]
): { hits: number; support: number; recall: number } => {
  let hits = 0;
  let support = 0;
  for (let i = 0; i < yTrue.length; i += 1) {
    const truth = yTrue[i];
    const pred = yPred[i];
    if (truth === undefined || pred === undefined) {
      continue;
    }
    if (needsGavin.includes(truth)) {
      support += 1;
      if (needsGavin.includes(pred)) {
        hits += 1;
      }
    }
  }
  return {
    hits,
    recall: support === 0 ? 0 : hits / support,
    support,
  };
};

export const autoClearRate = (
  yPred: readonly string[],
  autoClear: readonly string[]
): number =>
  yPred.length === 0
    ? 0
    : yPred.filter((label) => autoClear.includes(label)).length / yPred.length;

// oxlint-disable-next-line complexity -- Headline metrics, CI, and the operating curve share one report.
export const inboxZeroReport = (options: {
  readonly yTrue: readonly string[];
  readonly yPred: readonly string[];
  readonly needsGavin: readonly string[];
  readonly autoClear: readonly string[];
  readonly scores?: readonly (number | undefined)[];
  readonly recallGoal?: number;
}): {
  readonly needsGavinRecall: number;
  readonly needsGavinSupport: number;
  readonly needsGavinInterval: ConfidenceInterval | null;
  readonly autoClearRate: number;
  readonly replyRecall: number;
  readonly unsubscribePrecision: number;
  readonly operating: {
    readonly threshold: number | null;
    readonly needsGavinRecall: number;
    readonly autoClearRate: number;
    readonly meetsRecallGoal: boolean;
  };
  readonly curve: readonly {
    readonly threshold: number;
    readonly needsGavinRecall: number;
    readonly autoClearRate: number;
  }[];
} => {
  const recallGoal = options.recallGoal ?? 0.95;
  const headline = needsGavinRecall(
    options.yTrue,
    options.yPred,
    options.needsGavin
  );
  const reply = classificationReport(options.yTrue, options.yPred, [
    "reply",
    "wait_for_gavin",
    "archive",
    "unsubscribe",
    "not-needed",
  ]);
  const scores = options.scores ?? [];
  const hasScores =
    scores.length === options.yTrue.length &&
    scores.every((score) => score !== undefined);
  const curve: {
    threshold: number;
    needsGavinRecall: number;
    autoClearRate: number;
  }[] = [];
  if (hasScores) {
    for (let step = 0; step <= 20; step += 1) {
      const threshold = step / 20;
      const pred = scores.map((score) =>
        (score ?? 0) >= threshold ? "reply" : "archive"
      );
      curve.push({
        autoClearRate: autoClearRate(pred, options.autoClear),
        needsGavinRecall: needsGavinRecall(
          options.yTrue,
          pred,
          options.needsGavin
        ).recall,
        threshold,
      });
    }
  } else {
    curve.push({
      autoClearRate: autoClearRate(options.yPred, options.autoClear),
      needsGavinRecall: headline.recall,
      threshold: 0,
    });
  }
  const eligible = curve.filter(
    (point) => point.needsGavinRecall >= recallGoal
  );
  const operatingPoint =
    eligible.toSorted(
      (left, right) => right.autoClearRate - left.autoClearRate
    )[0] ??
    curve.toSorted(
      (left, right) => right.needsGavinRecall - left.needsGavinRecall
    )[0];
  return {
    autoClearRate: autoClearRate(options.yPred, options.autoClear),
    curve,
    needsGavinInterval:
      headline.support === 0
        ? null
        : wilsonInterval(headline.hits, headline.support),
    needsGavinRecall: headline.recall,
    needsGavinSupport: headline.support,
    operating: {
      autoClearRate: operatingPoint?.autoClearRate ?? 0,
      meetsRecallGoal: (operatingPoint?.needsGavinRecall ?? 0) >= recallGoal,
      needsGavinRecall: operatingPoint?.needsGavinRecall ?? 0,
      threshold: hasScores ? (operatingPoint?.threshold ?? null) : null,
    },
    replyRecall: reply.byClass.reply?.recall ?? 0,
    unsubscribePrecision: reply.byClass.unsubscribe?.precision ?? 0,
  };
};
