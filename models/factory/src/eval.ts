import type { TaskSpec } from "./specs.ts";

export const hourMs = 3_600_000;

export interface ConfidenceInterval {
  readonly count: number;
  readonly estimate: number;
  readonly lower: number;
  readonly upper: number;
}

export const wilsonInterval = (
  successes: number,
  count: number,
  z = 1.95996398454
): ConfidenceInterval | null => {
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    !Number.isSafeInteger(successes) ||
    successes < 0 ||
    successes > count ||
    !Number.isFinite(z) ||
    z <= 0
  ) {
    return null;
  }
  const estimate = successes / count;
  const squared = z ** 2;
  const denominator = 1 + squared / count;
  const center = (estimate + squared / (2 * count)) / denominator;
  const margin =
    (z *
      Math.sqrt((estimate * (1 - estimate) + squared / (4 * count)) / count)) /
    denominator;
  return {
    count,
    estimate,
    lower: Math.max(0, center - margin),
    upper: Math.min(1, center + margin),
  };
};

const validScores = (values: readonly number[]): boolean =>
  values.every((value) => Number.isFinite(value) && value >= 0 && value <= 1);

// Hoeffding bounds do not assume normality or collapse to zero width for constant scores.
export const boundedMeanInterval = (
  values: readonly number[],
  alpha = 0.05
): ConfidenceInterval | null => {
  if (
    values.length === 0 ||
    !validScores(values) ||
    !(alpha > 0 && alpha < 1)
  ) {
    return null;
  }
  const count = values.length;
  const estimate = values.reduce((sum, value) => sum + value, 0) / count;
  const margin = Math.sqrt(Math.log(2 / alpha) / (2 * count));
  return {
    count,
    estimate,
    lower: Math.max(0, estimate - margin),
    upper: Math.min(1, estimate + margin),
  };
};

export interface EvaluationSample {
  readonly subjectId: string;
  readonly observedAt: number;
  readonly source:
    | { readonly kind: "frozen"; readonly holdout: string }
    | {
        readonly kind: "reconciled";
        readonly exposedAt: number;
        readonly artifactId: string | null;
      };
  readonly scores: Readonly<Record<string, number>>;
}

type MetricKind = TaskSpec["rollingGates"][number]["kind"];
export interface GateResult {
  readonly metric: string;
  readonly count: number;
  readonly interval: ConfidenceInterval | null;
  readonly status: "passed" | "below-threshold" | "insufficient" | "invalid";
}

const intervalFor = (
  kind: MetricKind,
  values: readonly number[],
  baseline = false
): ConfidenceInterval | null => {
  if (kind === "bounded-mean") {
    return boundedMeanInterval(values, baseline ? 0.025 : undefined);
  }
  if (!values.every((value) => value === 0 || value === 1)) {
    return null;
  }
  return wilsonInterval(
    values.filter((value) => value === 1).length,
    values.length,
    baseline ? 2.2414027276 : undefined
  );
};

const scoresFor = (
  samples: readonly EvaluationSample[],
  metric: string
): ReadonlyMap<string, number> | null => {
  const values = new Map<string, number>();
  for (const { subjectId, scores } of samples) {
    if (!Object.hasOwn(scores, metric)) {
      continue;
    }
    const score = scores[metric];
    if (
      score === undefined ||
      values.has(subjectId) ||
      subjectId.length === 0
    ) {
      return null;
    }
    values.set(subjectId, score);
  }
  return values;
};

const evaluateGate = (
  gate: TaskSpec["rollingGates"][number] | TaskSpec["frozenGates"][number],
  samples: readonly EvaluationSample[]
): GateResult => {
  const scores = scoresFor(samples, gate.metric);
  const values = scores === null ? [] : [...scores.values()];
  const interval = intervalFor(gate.kind, values);
  const count = values.length;
  let status: GateResult["status"];
  if (scores === null || (count > 0 && interval === null)) {
    status = "invalid";
  } else if (count < gate.minSamples || interval === null) {
    status = "insufficient";
  } else {
    status =
      interval.lower >= gate.minLowerBound ? "passed" : "below-threshold";
  }
  return { count, interval, metric: gate.metric, status };
};

export const evaluateFrozen = (
  spec: TaskSpec,
  samples: readonly EvaluationSample[],
  now: number
): readonly GateResult[] =>
  spec.frozenGates.map((gate) =>
    evaluateGate(
      gate,
      samples.filter(
        ({ source, observedAt }) =>
          source.kind === "frozen" &&
          source.holdout === gate.holdout &&
          observedAt >= gate.from &&
          observedAt <= gate.through &&
          observedAt <= now
      )
    )
  );

export const rollingSamples = (
  samples: readonly EvaluationSample[],
  from: number,
  now: number
): readonly EvaluationSample[] =>
  samples.filter(
    ({ observedAt, source }) =>
      source.kind === "reconciled" &&
      source.exposedAt <= observedAt &&
      observedAt >= from &&
      observedAt <= now
  );

export const evaluateRolling = (
  spec: TaskSpec,
  samples: readonly EvaluationSample[],
  now: number
): readonly GateResult[] =>
  spec.rollingGates.map((gate) =>
    evaluateGate(
      gate,
      rollingSamples(samples, now - gate.windowHours * hourMs, now)
    )
  );

export interface BaselineResult {
  readonly passed: boolean;
  readonly lowerDelta: number | null;
  readonly count: number;
}

export const compareBaseline = (
  spec: TaskSpec,
  candidate: readonly EvaluationSample[],
  incumbent: readonly EvaluationSample[],
  now: number
): BaselineResult => {
  const { metric, minDelta } = spec.baselineComparison;
  const gate = spec.rollingGates.find((entry) => entry.metric === metric);
  const noComparison = { count: 0, lowerDelta: null, passed: false };
  if (gate === undefined) {
    return noComparison;
  }

  const from = now - gate.windowHours * hourMs;
  const current = scoresFor(rollingSamples(candidate, from, now), metric);
  const previous = scoresFor(rollingSamples(incumbent, from, now), metric);
  if (current === null || previous === null) {
    return noComparison;
  }
  const pairs = [...current].flatMap(([id, score]) => {
    const baseline = previous.get(id);
    return baseline === undefined ? [] : [{ baseline, score }];
  });
  // Use 97.5% marginal intervals for a conservative difference bound on matched subjects.
  const cand = intervalFor(
    gate.kind,
    pairs.map(({ score }) => score),
    true
  );
  const base = intervalFor(
    gate.kind,
    pairs.map(({ baseline }) => baseline),
    true
  );
  if (cand === null || base === null || pairs.length < gate.minSamples) {
    return { ...noComparison, count: pairs.length };
  }
  const lowerDelta = cand.lower - base.upper;
  return { count: pairs.length, lowerDelta, passed: lowerDelta >= minDelta };
};
