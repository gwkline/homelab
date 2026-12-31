// oxlint-disable max-classes-per-file -- InboxHistory and its typed error are one adapter contract.
import { Context, DateTime, Effect, Schema } from "effect";

import { hourMs } from "./eval.ts";
import type { EvaluationSample } from "./eval.ts";
import { TriageLabelSchema } from "./records.ts";
import type { Outcome, Prediction, TimeRange, TriageLabel } from "./records.ts";
import type { SourceId } from "./source-provenance.ts";
import { EpochMs, NonEmpty, Probability } from "./specs.ts";
import { OutcomeStore } from "./store.ts";

const isTriageLabel = Schema.is(TriageLabelSchema);

const logRow = Schema.Struct({
  auto_archive: Schema.optionalKey(Schema.Boolean),
  confidence: Schema.NullOr(Probability),
  from: Schema.String,
  message_id: NonEmpty,
  model_version: Schema.NullOr(Schema.String),
  p_respond: Schema.optionalKey(Schema.NullOr(Probability)),
  predicted: TriageLabelSchema,
  ts: Schema.DateTimeUtcFromString,
});

const decodeLogRow = Schema.decodeUnknownEffect(Schema.fromJsonString(logRow));
const triagePredictionId = (
  messageId: string,
  predictedAt: number,
  modelVersion: string | null,
  sourceId: SourceId | undefined
): string =>
  JSON.stringify(
    sourceId === undefined
      ? ["email-classifier", messageId, predictedAt, modelVersion]
      : ["email-classifier", sourceId, messageId, predictedAt, modelVersion]
  );
const senderDomain = (from: string): string | null =>
  /@(?<domain>[\w-]+(?:\.[\w-]+)*)(?:\s*>\s*|\s*)$/u
    .exec(from)
    ?.groups?.domain?.toLowerCase() ?? null;

export const parseTriageLog = (jsonl: string) =>
  Effect.forEach(
    jsonl.split(/\r?\n/u).filter((line) => line.trim() !== ""),
    (line) => decodeLogRow(line)
  );

export const triageLogPredictions = (
  rows: readonly (typeof logRow.Type)[],
  sourceId: SourceId | undefined
): readonly Prediction[] =>
  rows
    .filter((row) => row.auto_archive !== true)
    .map((row) => {
      const predictedAt = DateTime.toEpochMillis(row.ts);
      return {
        artifactId: null,
        id: triagePredictionId(
          row.message_id,
          predictedAt,
          row.model_version,
          sourceId
        ),
        messageId: row.message_id,
        modelVersion: row.model_version === "" ? null : row.model_version,
        predicted: row.predicted,
        predictedAt,
        respondScore: row.p_respond ?? null,
        senderDomain: senderDomain(row.from),
        ...(sourceId === undefined ? {} : { sourceId }),
        taskId: "email-classifier",
      };
    });

export const ingestTriageLog = Effect.fn("ModelFactory.ingestTriageLog")(
  function* ingestTriageLog(jsonl: string, sourceId?: SourceId) {
    const store = yield* OutcomeStore;
    const rows = yield* parseTriageLog(jsonl);
    let inserted = 0;
    for (const prediction of triageLogPredictions(rows, sourceId)) {
      const fresh = yield* store.recordPrediction(prediction);
      inserted += Number(fresh);
    }
    return inserted;
  }
);

export interface InboxObservation {
  readonly asOf: number;
  readonly initialInInbox: boolean;
  readonly initialRead: boolean;
  readonly events: readonly InboxEvent[];
}

type InboxEvent =
  | {
      readonly at: number;
      readonly kind: "reply" | "read" | "unread" | "restore-inbox";
    }
  | {
      readonly at: number;
      readonly kind: "archive";
      readonly actor: "human" | "automation" | "unknown";
    };

// oxlint-disable-next-line unicorn/throw-new-error -- TaggedError is a class factory, not a constructor.
export class InboxHistoryError extends Schema.TaggedError<InboxHistoryError>()(
  "InboxHistoryError",
  {
    message: Schema.String,
  }
) {}

export class InboxHistory extends Context.Service<
  InboxHistory,
  {
    readonly observe: (
      prediction: Prediction,
      window: TimeRange
    ) => Effect.Effect<InboxObservation | null, InboxHistoryError>;
  }
>()("homelab/model-factory/InboxHistory") {}

export const newestTriagePredictions = (
  predictions: readonly Prediction[]
): readonly Prediction[] => {
  const bySourceArtifactAndMessage = new Map<string, Prediction>();
  for (const prediction of predictions) {
    if (
      prediction.taskId !== "email-classifier" ||
      !isTriageLabel(prediction.predicted)
    ) {
      continue;
    }
    const key = JSON.stringify([
      prediction.sourceId ?? null,
      prediction.artifactId,
      prediction.messageId,
    ]);
    const existing = bySourceArtifactAndMessage.get(key);
    if (
      existing === undefined ||
      prediction.predictedAt > existing.predictedAt ||
      (prediction.predictedAt === existing.predictedAt &&
        prediction.id > existing.id)
    ) {
      bySourceArtifactAndMessage.set(key, prediction);
    }
  }
  return [...bySourceArtifactAndMessage.values()].toSorted(
    (a, b) => a.predictedAt - b.predictedAt || a.id.localeCompare(b.id)
  );
};

export const deriveTriageLabel = (
  window: TimeRange,
  observation: InboxObservation | null
): TriageLabel | null => {
  if (observation?.asOf !== window.through) {
    return null;
  }
  let inInbox = observation.initialInInbox;
  let isRead = observation.initialRead;
  let humanArchived = false;
  const events = observation.events
    .filter(({ at }) => at > window.from && at <= window.through)
    .toSorted((a, b) => a.at - b.at);
  for (const event of events) {
    switch (event.kind) {
      case "reply": {
        return "respond";
      }
      case "archive": {
        inInbox = false;
        humanArchived = event.actor === "human";
        break;
      }
      case "restore-inbox": {
        inInbox = true;
        humanArchived = false;
        break;
      }
      case "read": {
        isRead = true;
        break;
      }
      case "unread": {
        isRead = false;
        break;
      }
      default: {
        break;
      }
    }
  }
  if (humanArchived && !inInbox) {
    return "archive";
  }
  return inInbox && isRead ? "mark-read" : null;
};

export interface ResolvedPrediction {
  readonly prediction: Prediction;
  readonly actual: TriageLabel;
  readonly observedAt: number;
}

const rate = (numerator: number, denominator: number): number | null =>
  denominator === 0 ? null : numerator / denominator;

const measures = (tp: number, fp: number, fn: number) => ({
  f1: rate(2 * tp, 2 * tp + fp + fn),
  falseNegative: fn,
  falsePositive: fp,
  precision: rate(tp, tp + fp),
  recall: rate(tp, tp + fn),
  truePositive: tp,
});

const perClass = (rows: readonly ResolvedPrediction[]) => {
  const forLabel = (label: TriageLabel) => {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const { prediction, actual } of rows) {
      tp += Number(actual === label && prediction.predicted === label);
      fp += Number(actual !== label && prediction.predicted === label);
      fn += Number(actual === label && prediction.predicted !== label);
    }
    return measures(tp, fp, fn);
  };
  return {
    archive: forLabel("archive"),
    "mark-read": forLabel("mark-read"),
    respond: forLabel("respond"),
  };
};

export const triageDrift = (
  rows: readonly ResolvedPrediction[],
  thresholds: readonly number[]
) => {
  const domains = new Map<string, ResolvedPrediction[]>();
  const scored: { readonly score: number; readonly actual: TriageLabel }[] = [];
  for (const row of rows) {
    const { senderDomain: domain, respondScore: score } = row.prediction;
    if (domain !== null) {
      const group = domains.get(domain) ?? [];
      group.push(row);
      domains.set(domain, group);
    }
    if (score !== null) {
      scored.push({ actual: row.actual, score });
    }
  }
  const respondThresholds = [...new Set(thresholds)]
    .toSorted((a, b) => a - b)
    .map((threshold) => {
      let tp = 0;
      let fp = 0;
      let fn = 0;
      for (const { score, actual } of scored) {
        tp += Number(actual === "respond" && score >= threshold);
        fp += Number(actual !== "respond" && score >= threshold);
        fn += Number(actual === "respond" && score < threshold);
      }
      return {
        missingScores: rows.length - scored.length,
        scored: scored.length,
        threshold,
        ...measures(tp, fp, fn),
      };
    });
  return {
    mispredictions: rows.filter(
      ({ prediction, actual }) => prediction.predicted !== actual
    ),
    perClass: perClass(rows),
    perSenderDomain: Object.fromEntries(
      [...domains].map(([domain, group]) => [domain, perClass(group)])
    ),
    respondThresholds,
  };
};

export const respondRecallSamples = (
  rows: readonly ResolvedPrediction[]
): readonly EvaluationSample[] =>
  rows
    .filter(({ actual }) => actual === "respond")
    .map(({ prediction, observedAt }) => ({
      observedAt,
      scores: { "respond-recall": Number(prediction.predicted === "respond") },
      source: {
        artifactId: prediction.artifactId,
        exposedAt: prediction.predictedAt,
        kind: "reconciled",
      },
      subjectId: prediction.messageId,
    }));

const ReconcileOptions = Schema.Struct({
  asOf: EpochMs,
  from: EpochMs,
  thresholds: Schema.Array(Probability),
  windowDays: Schema.Int.check(Schema.isBetween({ maximum: 365, minimum: 1 })),
}).check(
  Schema.makeFilter(
    ({ from, asOf }) =>
      from <= asOf || "Expected an ordered reconciliation window"
  )
);

const collapseSourceCopies = (
  resolved: readonly ResolvedPrediction[],
  pending: readonly Prediction[]
) => {
  const key = (prediction: Prediction) =>
    JSON.stringify([prediction.artifactId, prediction.messageId]);
  const legacyGroups = new Set(
    [...resolved.map(({ prediction }) => prediction), ...pending]
      .filter(({ sourceId }) => sourceId === undefined)
      .map(key)
  );
  const eligible = (prediction: Prediction, group: string) =>
    prediction.sourceId === undefined || !legacyGroups.has(group);
  const winners = new Map<string, ResolvedPrediction>();
  for (const row of resolved) {
    const group = key(row.prediction);
    const prior = winners.get(group);
    if (
      eligible(row.prediction, group) &&
      (prior === undefined || row.prediction.id > prior.prediction.id)
    ) {
      winners.set(group, row);
    }
  }
  const unresolved = new Map<string, Prediction>();
  for (const prediction of pending) {
    const group = key(prediction);
    if (!eligible(prediction, group) || winners.has(group)) {
      continue;
    }
    const prior = unresolved.get(group);
    if (prior === undefined || prediction.id > prior.id) {
      unresolved.set(group, prediction);
    }
  }
  return {
    pending: pending.filter(
      (prediction) => unresolved.get(key(prediction)) === prediction
    ),
    resolved: resolved.filter(
      (row) => winners.get(key(row.prediction)) === row
    ),
  };
};

const collectTriageReconciliation = Effect.fn("ModelFactory.reconcileTriage")(
  function* collectTriageReconciliation(
    input: typeof ReconcileOptions.Type,
    stageWrites: boolean
  ) {
    const { from, asOf, windowDays, thresholds } =
      yield* Schema.decodeUnknownEffect(ReconcileOptions)(input);
    const store = yield* OutcomeStore;
    const history = yield* InboxHistory;
    const range = { from, through: asOf };
    const predictions = newestTriagePredictions(
      yield* store.listPredictions("email-classifier", range)
    );
    const allOutcomes = yield* store.listOutcomes(
      "email-classifier",
      range,
      Number.MAX_SAFE_INTEGER
    );
    const persistedIds = new Set(
      allOutcomes.map(({ predictionId }) => predictionId)
    );
    const known = new Map(
      allOutcomes
        .filter((outcome) => outcome.observedAt <= asOf)
        .map((outcome) => [outcome.predictionId, outcome])
    );
    const resolved: ResolvedPrediction[] = [];
    const pending: Prediction[] = [];
    const stagedOutcomes: Outcome[] = [];
    for (const prediction of predictions) {
      let outcome: Outcome | undefined = known.get(prediction.id);
      if (outcome === undefined && !persistedIds.has(prediction.id)) {
        const through = prediction.predictedAt + windowDays * 24 * hourMs;
        const window = { from: prediction.predictedAt, through };
        if (through <= asOf) {
          const observation = yield* history.observe(prediction, window);
          const label = deriveTriageLabel(window, observation);
          if (label !== null) {
            const record = {
              label,
              observedAt: through,
              predictionId: prediction.id,
            };
            if (stageWrites) {
              stagedOutcomes.push(record);
              outcome = record;
            } else if (yield* store.recordOutcome(record)) {
              outcome = record;
            } else {
              const persisted = yield* store.listOutcomes(
                "email-classifier",
                {
                  from: prediction.predictedAt,
                  through: prediction.predictedAt,
                },
                asOf
              );
              outcome = persisted.find(
                ({ predictionId }) => predictionId === prediction.id
              );
            }
          }
        }
      }
      if (outcome === undefined || !isTriageLabel(outcome.label)) {
        pending.push(prediction);
      } else {
        resolved.push({
          actual: outcome.label,
          observedAt: outcome.observedAt,
          prediction,
        });
      }
    }
    const report = stageWrites
      ? { pending, resolved }
      : collapseSourceCopies(resolved, pending);
    return {
      report: { ...report, ...triageDrift(report.resolved, thresholds) },
      stagedOutcomes,
    };
  }
);

export const stageTriageReconciliation = (
  input: typeof ReconcileOptions.Type
) =>
  collectTriageReconciliation(input, true).pipe(
    Effect.map(({ report, stagedOutcomes }) => ({ ...report, stagedOutcomes }))
  );

export const reconcileTriage = (input: typeof ReconcileOptions.Type) =>
  collectTriageReconciliation(input, false).pipe(
    Effect.map(({ report }) => report)
  );
