// oxlint-disable max-classes-per-file -- Config error and pipeline result types belong to one operational module.
import { createHash, randomBytes } from "node:crypto";

import { Clock, Duration, Effect, Schema } from "effect";

import {
  assertSanitizedAggregate,
  toAggregateLineage,
} from "./aggregate-contract.ts";
import type {
  AggregateAuditEntry,
  AggregateOutcomeBreakdown,
  AggregateShadowComparison,
  EmailAggregateRunRecord,
} from "./aggregate-contract.ts";
import { evaluateFrozen, evaluateRolling, hourMs } from "./eval.ts";
import type { EvaluationSample } from "./eval.ts";
import type { ArtifactRecord } from "./promote.ts";
import {
  InboxHistory,
  ingestTriageLog,
  newestTriagePredictions,
  parseTriageLog,
  respondRecallSamples,
  stageTriageReconciliation,
  triageDrift,
  triageLogPredictions,
} from "./reconcile.ts";
import type { ResolvedPrediction } from "./reconcile.ts";
import {
  GMAIL_HISTORY_ID_PATTERN,
  GmailHistoryIdSchema,
  ReconciliationCheckpointError,
  ReconciliationStateStore,
  compareObservationPosition,
  compareRunIds,
} from "./reconciliation-store.ts";
import type {
  OutcomeCorrection,
  ReconciliationCursor,
} from "./reconciliation-store.ts";
import { inRange } from "./records.ts";
import type { Prediction } from "./records.ts";
import {
  evaluateEmailShadow,
  satisfiesAutoArchiveBoundary,
  STRICT_RESPOND_THRESHOLD,
  toAggregateGateResults,
} from "./shadow-eval.ts";
import {
  admitDedicatedPersonalSource,
  SourceProvenanceSchema,
} from "./source-provenance.ts";
import type { SourceId } from "./source-provenance.ts";
import { EpochMs, NonEmpty, Probability } from "./specs.ts";
import type { TaskSpec } from "./specs.ts";
import { OutcomeStore } from "./store.ts";
import { taskSpecs } from "./tasks.ts";

const DEFAULT_LOCK_KEY = "email-classifier:reconcile";
const DEFAULT_CURSOR_KEY = "email-classifier:default";
const DEFAULT_LOCK_TTL_MS = 15 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 200;
const DEFAULT_HORIZON_DAYS = 7;
const DEFAULT_LOOKBACK_DAYS = 30;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_BACKOFF_MS = 100;

// oxlint-disable-next-line unicorn/throw-new-error -- TaggedError is a class factory, not a constructor.
export class ReconciliationConfigError extends Schema.TaggedError<ReconciliationConfigError>()(
  "ReconciliationConfigError",
  {
    code: Schema.Literals(["opt-in-required", "invalid-config"]),
    message: Schema.String,
  }
) {}

export const EmailReconciliationConfigSchema = Schema.Struct({
  actor: Schema.optionalKey(NonEmpty),
  asOf: Schema.optionalKey(EpochMs),
  candidateArtifactId: Schema.optionalKey(Schema.NullOr(NonEmpty)),
  currentArtifactId: Schema.optionalKey(Schema.NullOr(NonEmpty)),
  cursorKey: Schema.optionalKey(NonEmpty),
  from: Schema.optionalKey(EpochMs),
  gmailHistoryId: Schema.optionalKey(Schema.NullOr(GmailHistoryIdSchema)),
  horizonDays: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 365, minimum: 1 }))
  ),
  inputJsonl: Schema.optionalKey(Schema.String),
  lockKey: Schema.optionalKey(NonEmpty),
  lockTtlMs: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1000))
  ),
  maxBatchSize: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 5000, minimum: 1 }))
  ),
  maxRetries: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 10, minimum: 0 }))
  ),
  mode: Schema.Literals(["dry-run", "live"]),
  optIn: Schema.Boolean,
  retryBackoffMs: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 60_000, minimum: 0 }))
  ),
  runId: Schema.optionalKey(NonEmpty),
  sourceProvenance: Schema.optional(Schema.NullOr(SourceProvenanceSchema)),
  thresholds: Schema.optionalKey(Schema.Array(Probability)),
});
export type EmailReconciliationConfig =
  typeof EmailReconciliationConfigSchema.Type;

export interface EmailReconciliationRuntimeOptions {
  readonly candidatePredictions?: readonly Prediction[];
  readonly frozenSamples?: readonly EvaluationSample[];
  readonly getLatestGmailHistoryId?: () => Effect.Effect<string | null>;
  readonly restoredMessageIds?: ReadonlySet<string>;
  readonly spec?: TaskSpec;
}

export interface EmailReconciliationResult {
  readonly aggregate: EmailAggregateRunRecord | null;
  readonly cursor: ReconciliationCursor | null;
  readonly importedPredictions: number;
  readonly manualCorrectionsConsumed: number;
  readonly mode: "dry-run" | "live";
  readonly runId: string;
  readonly status: "succeeded" | "skipped-overlap";
}

// Parse private Mac-side predictions.jsonl lines strictly to detect
// auto_archive: true message IDs (automation provenance / proxy counts).
// Never logs or returns raw message content.
export const extractAutoArchiveMessageIds = (
  jsonl: string
): ReadonlySet<string> => {
  const ids = new Set<string>();
  for (const line of jsonl.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed === "") {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        (parsed as Record<string, unknown>).auto_archive === true &&
        typeof (parsed as Record<string, unknown>).message_id === "string"
      ) {
        ids.add((parsed as Record<string, unknown>).message_id as string);
      }
    } catch {
      // Malformed lines are validated strictly by ingestTriageLog.
    }
  }
  return ids;
};

const retryWithBackoff = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  maxRetries: number,
  backoffMs: number
): Effect.Effect<A, E, R> =>
  Effect.gen(function* retryLoop() {
    let attempt = 0;
    for (;;) {
      const result = yield* Effect.result(effect);
      if (result._tag === "Success") {
        return result.success;
      }
      if (attempt >= maxRetries) {
        return yield* Effect.fail(result.failure);
      }
      attempt += 1;
      if (backoffMs > 0) {
        yield* Effect.sleep(Duration.millis(backoffMs * attempt));
      }
    }
  });

const isAfterCursor = (
  prediction: Prediction,
  cursor: ReconciliationCursor | null
): boolean =>
  cursor === null ||
  compareObservationPosition(prediction, {
    id: cursor.lastPredictionId,
    predictedAt: cursor.lastPredictedAt,
  }) > 0;

const selectObservationBatch = Effect.fnUntraced(
  function* selectObservationBatch(
    store: OutcomeStore["Service"],
    from: number,
    now: number,
    horizonDays: number,
    maxBatchSize: number,
    existingCursor: ReconciliationCursor | null
  ) {
    const range = { from, through: now };
    const predictions = newestTriagePredictions(
      yield* store.listPredictions("email-classifier", range)
    );
    const known = new Set(
      (yield* store.listOutcomes(
        "email-classifier",
        range,
        Number.MAX_SAFE_INTEGER
      )).map(({ predictionId }) => predictionId)
    );
    const eligible = predictions
      .filter(
        (prediction) =>
          !known.has(prediction.id) &&
          prediction.predictedAt + horizonDays * 24 * hourMs <= now
      )
      .toSorted(compareObservationPosition);
    const prior = existingCursor?.observationRotation;
    const remaining =
      prior === undefined
        ? []
        : eligible.filter(
            (prediction) =>
              compareObservationPosition(prediction, prior.after) > 0 &&
              compareObservationPosition(prediction, prior.through) <= 0
          );
    const cycle = remaining.length > 0 ? remaining : eligible;
    const through = remaining.length > 0 ? prior?.through : eligible.at(-1);
    const batch = cycle.slice(0, maxBatchSize);
    const lastSelected = batch.at(-1) ?? null;
    const rotation =
      lastSelected === null ||
      through === undefined ||
      cycle.length <= batch.length
        ? undefined
        : {
            after: {
              id: lastSelected.id,
              predictedAt: lastSelected.predictedAt,
            },
            through: { id: through.id, predictedAt: through.predictedAt },
          };
    return {
      deferred: eligible.length > batch.length,
      lastSelected,
      rotation,
      selectedIds: new Set(batch.map(({ id }) => id)),
    };
  }
);

const limitHistoryObservations = (
  history: InboxHistory["Service"],
  selectedIds: ReadonlySet<string>,
  deferred: boolean,
  lastSelected: Prediction | null
) => ({
  hasDeferred: () => deferred,
  lastObserved: () => lastSelected,
  service: InboxHistory.of({
    observe: (prediction, window) =>
      selectedIds.has(prediction.id)
        ? history.observe(prediction, window)
        : Effect.succeed(null),
  }),
});

const latestCorrectionFor = (
  prediction: Prediction,
  corrections: readonly OutcomeCorrection[]
): OutcomeCorrection | null => {
  let matched: OutcomeCorrection | null = null;
  for (const correction of corrections) {
    if (correction.sourceId !== prediction.sourceId) {
      continue;
    }
    const matchesPrediction =
      correction.predictionId !== null &&
      correction.predictionId === prediction.id;
    const matchesMessage =
      correction.predictionId === null &&
      correction.messageId === prediction.messageId;
    if (!matchesPrediction && !matchesMessage) {
      continue;
    }
    if (
      matched === null ||
      correction.correctedAt > matched.correctedAt ||
      (correction.correctedAt === matched.correctedAt &&
        correction.id > matched.id)
    ) {
      matched = correction;
    }
  }
  return matched;
};

const buildOutcomeBreakdown = (params: {
  readonly autoArchivedIds: ReadonlySet<string>;
  readonly asOf: number;
  readonly confirmedFromHistory: number;
  readonly confirmedFromManualCorrection: number;
  readonly horizonDays: number;
  readonly pending: readonly Prediction[];
  readonly resolved: readonly ResolvedPrediction[];
  readonly restoredMessageIds: ReadonlySet<string>;
}): AggregateOutcomeBreakdown => {
  const {
    autoArchivedIds,
    asOf,
    confirmedFromHistory,
    confirmedFromManualCorrection,
    horizonDays,
    pending,
    resolved,
    restoredMessageIds,
  } = params;
  const horizonMs = horizonDays * 24 * hourMs;
  let pendingInHorizon = 0;
  let pendingUnknownHistory = 0;
  for (const prediction of pending) {
    if (prediction.predictedAt + horizonMs > asOf) {
      pendingInHorizon += 1;
    } else {
      pendingUnknownHistory += 1;
    }
  }

  let missingRespondScores = 0;
  let missedReplies = 0;
  let falseArchives = 0;
  let inboxRestorations = 0;
  let inboxReductionCount = 0;
  let actualResponds = 0;
  let scoredRespondPredictions = 0;

  for (const { actual, prediction } of resolved) {
    if (prediction.respondScore === null) {
      missingRespondScores += 1;
    } else {
      scoredRespondPredictions += 1;
    }
    if (actual === "respond") {
      actualResponds += 1;
      if (prediction.predicted !== "respond") {
        missedReplies += 1;
      }
    }
    const restored = restoredMessageIds.has(prediction.messageId);
    if (restored) {
      inboxRestorations += 1;
    }
    if (
      (prediction.predicted === "archive" && actual === "respond") ||
      (prediction.predicted === "archive" && restored)
    ) {
      falseArchives += 1;
    }
    if (satisfiesAutoArchiveBoundary(prediction)) {
      inboxReductionCount += 1;
    }
  }

  const confirmedTotal = confirmedFromHistory + confirmedFromManualCorrection;
  const eligiblePredictions = resolved.length + pending.length;
  const proxyAutoArchived = autoArchivedIds.size;
  const denominator = resolved.length;

  return {
    confirmedFromHistory,
    confirmedFromManualCorrection,
    confirmedTotal,
    denominators: {
      actualResponds,
      autoArchivedProxies: proxyAutoArchived,
      confirmedOutcomes: confirmedTotal,
      eligiblePredictions,
      scoredRespondPredictions,
    },
    falseArchives,
    inboxReductionCount,
    inboxReductionDenominator: denominator,
    inboxReductionRate:
      denominator === 0 ? null : inboxReductionCount / denominator,
    inboxRestorations,
    missedReplies,
    missingRespondScores,
    pendingInHorizon,
    pendingUnknownHistory,
    proxyAutoArchived,
  };
};

const applyManualCorrections = (
  resolved: readonly ResolvedPrediction[],
  pending: readonly Prediction[],
  corrections: readonly OutcomeCorrection[]
) => {
  const consumedCorrectionIds: string[] = [];
  const resolvedByPredictionId = new Map<string, ResolvedPrediction>();
  let confirmedFromHistory = 0;
  let confirmedFromManualCorrection = 0;

  for (const row of resolved) {
    const override = latestCorrectionFor(row.prediction, corrections);
    if (override === null) {
      resolvedByPredictionId.set(row.prediction.id, row);
      confirmedFromHistory += 1;
    } else {
      resolvedByPredictionId.set(row.prediction.id, {
        actual: override.correctLabel,
        observedAt: Math.max(row.observedAt, override.correctedAt),
        prediction: row.prediction,
      });
      confirmedFromManualCorrection += 1;
      if (override.consumedAt === null) {
        consumedCorrectionIds.push(override.id);
      }
    }
  }

  const stillPending: Prediction[] = [];
  for (const prediction of pending) {
    const override = latestCorrectionFor(prediction, corrections);
    if (override === null) {
      stillPending.push(prediction);
    } else {
      resolvedByPredictionId.set(prediction.id, {
        actual: override.correctLabel,
        observedAt: override.correctedAt,
        prediction,
      });
      confirmedFromManualCorrection += 1;
      if (override.consumedAt === null) {
        consumedCorrectionIds.push(override.id);
      }
    }
  }

  return {
    confirmedFromHistory,
    confirmedFromManualCorrection,
    consumedCorrectionIds,
    finalResolved: [...resolvedByPredictionId.values()],
    stillPending,
  };
};

const evaluateGatesAndShadow = (params: {
  readonly candidateArtifact: ArtifactRecord | null;
  readonly candidatePredictions: readonly Prediction[] | undefined;
  readonly currentArtifact: ArtifactRecord | null;
  readonly finalResolved: readonly ResolvedPrediction[];
  readonly from: number;
  readonly frozenSamples: readonly EvaluationSample[];
  readonly horizonDays: number;
  readonly now: number;
  readonly restoredIds: ReadonlySet<string>;
  readonly spec: TaskSpec;
  readonly thresholds: readonly number[];
}) => {
  const {
    candidateArtifact,
    candidatePredictions,
    currentArtifact,
    finalResolved,
    from,
    frozenSamples,
    horizonDays,
    now,
    restoredIds,
    spec,
    thresholds,
  } = params;
  if (currentArtifact === null || candidateArtifact === null) {
    const recallSamples = respondRecallSamples(finalResolved);
    return {
      frozenGates: toAggregateGateResults(
        "frozen",
        spec.frozenGates,
        evaluateFrozen(spec, frozenSamples, now)
      ),
      rollingGates: toAggregateGateResults(
        "rolling",
        spec.rollingGates,
        evaluateRolling(spec, recallSamples, now)
      ),
      shadowComparison: null as AggregateShadowComparison | null,
    };
  }

  const resolvedByMessage = new Map(
    finalResolved.map((row) => [row.prediction.messageId, row])
  );
  const currentRows = finalResolved.filter(
    ({ prediction }) => prediction.artifactId === currentArtifact.artifactId
  );
  const candidateRows: ResolvedPrediction[] =
    candidatePredictions === undefined
      ? finalResolved.filter(
          ({ prediction }) =>
            prediction.artifactId === candidateArtifact.artifactId
        )
      : candidatePredictions.flatMap((prediction) => {
          const matched = resolvedByMessage.get(prediction.messageId);
          return matched === undefined
            ? []
            : [
                {
                  actual: matched.actual,
                  observedAt: matched.observedAt,
                  prediction,
                },
              ];
        });

  const { comparison, frozenGates, rollingGates } = evaluateEmailShadow({
    candidateArtifact,
    candidateResolved: candidateRows,
    currentArtifact,
    currentResolved: currentRows,
    frozenSamples,
    horizonDays,
    now,
    restoredMessageIds: restoredIds,
    spec,
    thresholds,
    window: { from, through: now },
  });
  return {
    frozenGates,
    rollingGates,
    shadowComparison: comparison as AggregateShadowComparison | null,
  };
};

interface ResolvedReconciliationParams {
  readonly actor: string;
  readonly cursorKey: string;
  readonly from: number;
  readonly horizonDays: number;
  readonly lockKey: string;
  readonly lockTtlMs: number;
  readonly maxBatchSize: number;
  readonly maxRetries: number;
  readonly now: number;
  readonly retryBackoffMs: number;
  readonly thresholds: readonly number[];
}

export const scopeKeyForSource = (key: string, sourceId: string): string =>
  JSON.stringify([sourceId, key]);

const scopeOutcomeStoreForSource = (
  store: OutcomeStore["Service"],
  sourceId: string
): OutcomeStore["Service"] => ({
  ...store,
  listPredictions: (taskId, window) =>
    store
      .listPredictions(taskId, window)
      .pipe(
        Effect.map((predictions) =>
          predictions.filter((prediction) => prediction.sourceId === sourceId)
        )
      ),
});

const DEFAULT_RUN_ORDER =
  /^(?<prefix>.+)-t(?<stamp>\d{15})-s(?<sequence>\d{6})(?:-[a-z0-9_-]{11})?$/iu;

const nextDefaultRunId = (
  cutoff: number,
  wallClockMs: number,
  previous?: string
): string => {
  const nonce = randomBytes(8).toString("base64url");
  const format = (prefix: string, stamp: number, sequence: number) =>
    `${prefix}-t${String(stamp).padStart(15, "0")}-s${String(sequence).padStart(6, "0")}-${nonce}`;
  const prefix = `email-reconcile-${cutoff}`;
  const candidate = format(prefix, wallClockMs, 0);
  if (previous === undefined) {
    return candidate;
  }
  const prior = DEFAULT_RUN_ORDER.exec(previous)?.groups;
  if (
    compareRunIds(candidate, previous) > 0 &&
    (prior?.prefix !== prefix || Number(prior.stamp) !== wallClockMs)
  ) {
    return candidate;
  }
  if (prior?.prefix === undefined) {
    const leadingZs = /^(z+)/u.exec(previous)?.[1]?.length ?? 0;
    const zPrefix = `${"z".repeat(Math.min(leadingZs + 1, 16))}-${prefix}`;
    const successor = format(zPrefix, wallClockMs, 0);
    return compareRunIds(successor, previous) > 0
      ? successor
      : format(`${previous}-next`, wallClockMs, 0);
  }
  const previousStamp = Number(prior.stamp);
  const nextSequence = Number(prior.sequence) + 1;
  if (wallClockMs > previousStamp || nextSequence === 1_000_000) {
    return format(prior.prefix, Math.max(previousStamp + 1, wallClockMs), 0);
  }
  return format(prior.prefix, previousStamp, nextSequence);
};

const resolveParams = (
  config: EmailReconciliationConfig,
  sourceId: string,
  now: number
): ResolvedReconciliationParams => ({
  actor: config.actor ?? "email-reconciler",
  cursorKey: scopeKeyForSource(
    config.cursorKey ?? DEFAULT_CURSOR_KEY,
    sourceId
  ),
  from: config.from ?? Math.max(0, now - DEFAULT_LOOKBACK_DAYS * 24 * hourMs),
  horizonDays: config.horizonDays ?? DEFAULT_HORIZON_DAYS,
  lockKey: scopeKeyForSource(config.lockKey ?? DEFAULT_LOCK_KEY, sourceId),
  lockTtlMs: config.lockTtlMs ?? DEFAULT_LOCK_TTL_MS,
  maxBatchSize: config.maxBatchSize ?? DEFAULT_BATCH_SIZE,
  maxRetries: config.maxRetries ?? DEFAULT_MAX_RETRIES,
  now,
  retryBackoffMs: config.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS,
  thresholds: [
    ...new Set([
      STRICT_RESPOND_THRESHOLD,
      ...(config.thresholds ?? [0.1, 0.2, 0.5]),
    ]),
  ].toSorted((a, b) => a - b),
});

const sliceInputBatch = (
  inputJsonl: string | undefined,
  existingCursor: ReconciliationCursor | null,
  maxBatchSize: number
) => {
  const allLines =
    inputJsonl === undefined
      ? []
      : inputJsonl.split(/\r?\n/u).filter((line) => line.trim() !== "");
  const existingOffset = existingCursor?.inputLineOffset ?? 0;
  const fingerprint = (end: number) =>
    createHash("sha256")
      .update(allLines.slice(0, end).join("\n"))
      .digest("hex");
  const oldDigest = existingCursor?.inputPrefixDigest;
  const rotated =
    allLines.length > 0 &&
    existingOffset > 0 &&
    (existingOffset > allLines.length ||
      fingerprint(existingOffset) !== oldDigest);
  const startOffset = rotated ? 0 : existingOffset;
  const batchLines = allLines.slice(startOffset, startOffset + maxBatchSize);
  const batchJsonl = batchLines.join("\n");
  const nextOffset = startOffset + batchLines.length;
  return {
    autoArchivedIds: extractAutoArchiveMessageIds(batchJsonl),
    batchJsonl,
    batchLength: batchLines.length,
    inputPrefixDigest:
      allLines.length === 0 ? oldDigest : fingerprint(nextOffset),
    nextOffset,
    rotated,
    startOffset,
  };
};

const loadInputBatch = Effect.fnUntraced(function* loadInputBatch(
  inputJsonl: string | undefined,
  existingCursor: ReconciliationCursor | null,
  maxBatchSize: number,
  sourceId: SourceId,
  isDryRun: boolean
) {
  const batch = sliceInputBatch(inputJsonl, existingCursor, maxBatchSize);
  if (isDryRun) {
    const rows = yield* parseTriageLog(inputJsonl ?? "");
    return {
      ...batch,
      importedPredictions: 0,
      previewPredictions: triageLogPredictions(
        rows.slice(batch.startOffset, batch.nextOffset),
        sourceId
      ),
    };
  }
  return {
    ...batch,
    importedPredictions:
      batch.batchLength > 0
        ? yield* ingestTriageLog(batch.batchJsonl, sourceId)
        : 0,
    previewPredictions: [],
  };
});

const loadDryRunReconcile = (
  from: number,
  now: number,
  maxBatchSize: number,
  thresholds: readonly number[],
  previewPredictions: readonly Prediction[]
) =>
  Effect.gen(function* dryRunReconcile() {
    const store = yield* OutcomeStore;
    const range = { from, through: now };
    const persisted = yield* store.listPredictions("email-classifier", range);
    const predictions = newestTriagePredictions([
      ...persisted,
      ...previewPredictions.filter(({ predictedAt }) =>
        inRange(predictedAt, range)
      ),
    ]).slice(0, maxBatchSize);
    const outcomes = new Map(
      (yield* store.listOutcomes(
        "email-classifier",
        { from, through: now },
        now
      )).map((o) => [o.predictionId, o])
    );
    const resolved: ResolvedPrediction[] = [];
    const pending: Prediction[] = [];
    for (const pred of predictions) {
      const found = outcomes.get(pred.id);
      if (
        found !== undefined &&
        (found.label === "respond" ||
          found.label === "archive" ||
          found.label === "mark-read")
      ) {
        resolved.push({
          actual: found.label,
          observedAt: found.observedAt,
          prediction: pred,
        });
      } else {
        pending.push(pred);
      }
    }
    return {
      pending,
      resolved,
      stagedOutcomes: [],
      ...triageDrift(resolved, thresholds),
    };
  });

const loadOptionalArtifact = (artifactId: string | null | undefined) =>
  Effect.gen(function* loadArtifact() {
    if (artifactId === undefined || artifactId === null) {
      return null;
    }
    const store = yield* OutcomeStore;
    return yield* store.getArtifact(artifactId);
  });

const advanceGmailHistoryId = (
  previous: string | null | undefined,
  next: string | null | undefined
): string | null => {
  const baseline =
    previous !== undefined &&
    previous !== null &&
    GMAIL_HISTORY_ID_PATTERN.test(previous)
      ? previous
      : null;
  const candidate = next ?? null;
  if (candidate === null) {
    return baseline;
  }
  if (baseline === null || baseline === candidate) {
    return candidate;
  }
  return BigInt(candidate) < BigInt(baseline) ? baseline : candidate;
};

const selectNextGmailHistoryId = (
  fetched: string | null,
  existing: string | null | undefined,
  configured: string | null | undefined
): string | null | undefined => {
  if (fetched !== null) {
    return fetched;
  }
  if (
    existing !== null &&
    existing !== undefined &&
    GMAIL_HISTORY_ID_PATTERN.test(existing)
  ) {
    return existing;
  }
  return configured;
};

const buildNextCursor = (params: {
  readonly cursorKey: string;
  readonly deferredObservationCursor?: Prediction | null;
  readonly existingCursor: ReconciliationCursor | null;
  readonly finalResolved: readonly ResolvedPrediction[];
  readonly gmailHistoryId: string | null | undefined;
  readonly inputPrefixDigest: string | undefined;
  readonly nextOffset: number;
  readonly now: number;
  readonly rotation: ReconciliationCursor["observationRotation"];
  readonly runId: string;
  readonly stillPending: readonly Prediction[];
}): ReconciliationCursor => {
  const {
    cursorKey,
    deferredObservationCursor,
    existingCursor,
    finalResolved,
    gmailHistoryId,
    inputPrefixDigest,
    nextOffset,
    now,
    rotation,
    runId,
    stillPending,
  } = params;
  const lastPrediction = [
    ...finalResolved.map((r) => r.prediction),
    ...stillPending,
  ]
    .toSorted(compareObservationPosition)
    .at(-1);
  const selected = deferredObservationCursor ?? lastPrediction;
  const cursorPrediction =
    selected !== undefined && isAfterCursor(selected, existingCursor)
      ? selected
      : null;

  return {
    cursorKey,
    gmailHistoryId: advanceGmailHistoryId(
      existingCursor?.gmailHistoryId,
      gmailHistoryId
    ),
    inputLineOffset: nextOffset,
    ...(inputPrefixDigest === undefined ? {} : { inputPrefixDigest }),
    lastPredictedAt:
      cursorPrediction?.predictedAt ?? existingCursor?.lastPredictedAt ?? 0,
    lastPredictionId:
      cursorPrediction?.id ?? existingCursor?.lastPredictionId ?? "",
    lastRunId: runId,
    ...(rotation === undefined ? {} : { observationRotation: rotation }),
    taskId: "email-classifier",
    updatedAt: now,
  };
};

const nextLockOwner = (runId: string): string =>
  `${runId}:${randomBytes(12).toString("hex")}`;

const duplicateRun = () =>
  new ReconciliationConfigError({
    code: "invalid-config",
    message: "A reconciliation run with this ID already exists for the source",
  });

export const runEmailReconciliation = Effect.fn(
  "ModelFactory.runEmailReconciliation"
)(function* runEmailReconciliation(
  rawConfig: EmailReconciliationConfig,
  runtime: EmailReconciliationRuntimeOptions = {}
) {
  const config = yield* Schema.decodeUnknownEffect(
    EmailReconciliationConfigSchema
  )(rawConfig);

  if (config.mode === "live" && !config.optIn) {
    return yield* new ReconciliationConfigError({
      code: "opt-in-required",
      message:
        "Live reconciliation requires explicit optIn=true (use mode='dry-run' for local dry runs)",
    });
  }

  // Establish dedicated personal-only source provenance BEFORE any lock,
  // cursor lookup, log import, Gmail enumeration/fetch, or aggregate storage (#993).
  const admittedSource = yield* admitDedicatedPersonalSource(
    config.sourceProvenance
  );

  const wallClockMs = yield* Clock.currentTimeMillis;
  const now = config.asOf ?? wallClockMs;
  const params = resolveParams(config, admittedSource.sourceId, now);
  if (params.from > params.now) {
    return yield* new ReconciliationConfigError({
      code: "invalid-config",
      message: "Reconciliation window 'from' must be <= 'asOf'",
    });
  }

  const {
    actor,
    cursorKey,
    from,
    horizonDays,
    lockKey,
    lockTtlMs,
    maxBatchSize,
    maxRetries,
    retryBackoffMs,
    thresholds,
  } = params;
  const spec = runtime.spec ?? taskSpecs["email-classifier"];
  const restoredIds = runtime.restoredMessageIds ?? new Set<string>();
  const frozenSamples = runtime.frozenSamples ?? [];

  const stateStore = yield* ReconciliationStateStore;
  const resolveRunId = Effect.fnUntraced(function* resolveRunId(
    cursor: ReconciliationCursor | null
  ) {
    if (config.runId !== undefined) {
      return config.runId;
    }
    const latest = yield* stateStore.latestAggregateRunId(
      admittedSource.sourceId,
      now
    );
    const prior = cursor?.lastRunId;
    const previous =
      prior !== undefined &&
      (latest === undefined || compareRunIds(prior, latest) > 0)
        ? prior
        : latest;
    return nextDefaultRunId(now, wallClockMs, previous);
  });

  const isDryRun = config.mode === "dry-run";
  const checkReplay = (runId: string) =>
    isDryRun
      ? Effect.void
      : stateStore
          .hasAggregateRun(admittedSource.sourceId, runId)
          .pipe(
            Effect.flatMap((exists) =>
              exists ? Effect.fail(duplicateRun()) : Effect.void
            )
          );
  const lockOwner = nextLockOwner(config.runId ?? "email-reconcile");
  let lockAcquired = false;

  if (!isDryRun) {
    lockAcquired = yield* stateStore.acquireLock(
      lockKey,
      lockOwner,
      yield* Clock.currentTimeMillis,
      lockTtlMs
    );
    if (!lockAcquired) {
      const previous =
        config.runId === undefined
          ? yield* stateStore.getCursor("email-classifier", cursorKey)
          : null;
      const runId = yield* resolveRunId(previous);
      yield* checkReplay(runId);
      const skipAudit: AggregateAuditEntry = {
        actor,
        at: now,
        id: `audit-${admittedSource.sourceId}-${runId}-overlap`,
        mode: config.mode,
        runId,
        sourceId: admittedSource.sourceId,
        sourceScope: "dedicated-personal",
        status: "skipped-overlap",
        summary:
          "Skipped reconciliation because another active run holds the lock",
        taskId: "email-classifier",
      };
      yield* stateStore.appendAudit(skipAudit);
      return {
        aggregate: null,
        cursor: null,
        importedPredictions: 0,
        manualCorrectionsConsumed: 0,
        mode: config.mode,
        runId,
        status: "skipped-overlap" as const,
      } satisfies EmailReconciliationResult;
    }
  }

  const baseOutcomeStore = yield* OutcomeStore;
  const scopedOutcomeStore = scopeOutcomeStoreForSource(
    baseOutcomeStore,
    admittedSource.sourceId
  );
  const chooseObservationBatch = (cursor: ReconciliationCursor | null) =>
    isDryRun
      ? Effect.succeed({
          deferred: false,
          lastSelected: null,
          rotation: cursor?.observationRotation,
          selectedIds: new Set<string>(),
        })
      : selectObservationBatch(
          scopedOutcomeStore,
          from,
          now,
          horizonDays,
          maxBatchSize,
          cursor
        );

  const executePipeline = Effect.gen(function* executePipeline() {
    const existingCursor = yield* stateStore.getCursor(
      "email-classifier",
      cursorKey
    );
    const runId = yield* resolveRunId(existingCursor);
    yield* checkReplay(runId);

    // Step 1: Bounded private JSONL import (never treats auto_archive as approval).
    const {
      autoArchivedIds,
      importedPredictions,
      inputPrefixDigest,
      nextOffset,
      previewPredictions,
      rotated,
    } = yield* loadInputBatch(
      config.inputJsonl,
      existingCursor,
      maxBatchSize,
      admittedSource.sourceId,
      isDryRun
    );
    const observationBatch = yield* chooseObservationBatch(existingCursor);
    const history = limitHistoryObservations(
      yield* InboxHistory,
      observationBatch.selectedIds,
      observationBatch.deferred,
      observationBatch.lastSelected
    );

    // Step 2: Reconcile predictions within [from, now] with retry/backoff,
    // strictly scoped to predictions tagged with the admitted sourceId (#993).
    const reconcileReport = yield* retryWithBackoff(
      (isDryRun
        ? loadDryRunReconcile(
            from,
            now,
            maxBatchSize,
            thresholds,
            previewPredictions
          )
        : stageTriageReconciliation({
            asOf: now,
            from,
            thresholds,
            windowDays: horizonDays,
          }).pipe(Effect.provideService(InboxHistory, history.service))
      ).pipe(Effect.provideService(OutcomeStore, scopedOutcomeStore)),
      maxRetries,
      retryBackoffMs
    );

    // Step 3: Apply explicit manual corrections effective at or before `now`
    // with precedence and provenance (model_outcomes remains immutable for
    // point-in-time --as-of queries).
    const allCorrections = yield* stateStore.listCorrections(
      "email-classifier",
      admittedSource.sourceId
    );
    const corrections = allCorrections.filter((c) => c.correctedAt <= now);
    const {
      confirmedFromHistory,
      confirmedFromManualCorrection,
      consumedCorrectionIds,
      finalResolved,
      stillPending,
    } = applyManualCorrections(
      reconcileReport.resolved,
      reconcileReport.pending,
      corrections
    );
    const drift = triageDrift(finalResolved, thresholds);

    // Step 4: Evaluate frozen/rolling gates and optional shadow comparison.
    const currentArtifact = yield* loadOptionalArtifact(
      config.currentArtifactId
    );
    const candidateArtifact = yield* loadOptionalArtifact(
      config.candidateArtifactId
    );

    const { frozenGates, rollingGates, shadowComparison } =
      evaluateGatesAndShadow({
        candidateArtifact,
        candidatePredictions: runtime.candidatePredictions,
        currentArtifact,
        finalResolved,
        from,
        frozenSamples,
        horizonDays,
        now,
        restoredIds,
        spec,
        thresholds,
      });

    const outcomes = buildOutcomeBreakdown({
      asOf: now,
      autoArchivedIds,
      confirmedFromHistory,
      confirmedFromManualCorrection,
      horizonDays,
      pending: stillPending,
      resolved: finalResolved,
      restoredMessageIds: restoredIds,
    });

    const eligiblePredictions = finalResolved.length + stillPending.length;
    const rawAggregate: EmailAggregateRunRecord = {
      candidateVersion: candidateArtifact?.modelVersion ?? null,
      completedAt: now,
      coverage: {
        confirmedCount: outcomes.confirmedTotal,
        coverageRate:
          eligiblePredictions === 0
            ? null
            : outcomes.confirmedTotal / eligiblePredictions,
        eligiblePredictions,
        pendingCount: stillPending.length,
        proxyCount: outcomes.proxyAutoArchived,
      },
      currentVersion: currentArtifact?.modelVersion ?? null,
      frozenGates,
      horizonDays,
      lineage: {
        candidate:
          candidateArtifact === null
            ? null
            : toAggregateLineage(candidateArtifact),
        current:
          currentArtifact === null ? null : toAggregateLineage(currentArtifact),
      },
      lossAvailable: false,
      manualCorrectionsConsumed: consumedCorrectionIds.length,
      mode: config.mode,
      outcomes,
      perClass: drift.perClass,
      respondThresholds: drift.respondThresholds,
      rollingGates,
      runId,
      schemaVersion: 1,
      shadowComparison,
      sourceId: admittedSource.sourceId,
      sourceScope: "dedicated-personal",
      taskId: "email-classifier",
    };

    const aggregate = yield* assertSanitizedAggregate(rawAggregate);
    const fetchedGmailHistoryId =
      runtime.getLatestGmailHistoryId === undefined || history.hasDeferred()
        ? null
        : yield* runtime
            .getLatestGmailHistoryId()
            .pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(Schema.NullOr(GmailHistoryIdSchema))
              )
            );
    const nextCursor = buildNextCursor({
      cursorKey,
      deferredObservationCursor: history.hasDeferred()
        ? history.lastObserved()
        : null,
      existingCursor,
      finalResolved,
      gmailHistoryId: selectNextGmailHistoryId(
        fetchedGmailHistoryId,
        existingCursor?.gmailHistoryId,
        config.gmailHistoryId
      ),
      inputPrefixDigest,
      nextOffset,
      now,
      rotation: observationBatch.rotation,
      runId,
      stillPending,
    });

    if (isDryRun) {
      return {
        aggregate,
        cursor: nextCursor,
        importedPredictions,
        manualCorrectionsConsumed: consumedCorrectionIds.length,
        mode: config.mode,
        runId,
        status: "succeeded" as const,
      } satisfies EmailReconciliationResult;
    }

    // Step 5: Atomic commit boundary — publish aggregate, mark corrections
    // consumed, record audit, and advance durable cursor ONLY after commit.
    const consumedCount = yield* stateStore
      .withCommitBoundary(
        Effect.gen(function* commitRun() {
          yield* stateStore.saveCursor(nextCursor, {
            allowInputOffsetReset: rotated,
            expectedCursor: existingCursor,
            lockKey,
            lockOwner,
          });
          if (!(yield* stateStore.publishAggregateRun(aggregate))) {
            return yield* duplicateRun();
          }
          const consumed =
            consumedCorrectionIds.length > 0
              ? yield* stateStore.markCorrectionsConsumed(
                  consumedCorrectionIds,
                  runId,
                  now
                )
              : 0;
          yield* stateStore.appendAudit({
            actor,
            at: now,
            id: `audit-${admittedSource.sourceId}-${runId}`,
            mode: config.mode,
            runId,
            sourceId: admittedSource.sourceId,
            sourceScope: "dedicated-personal",
            status: "succeeded",
            summary: `Reconciled ${outcomes.confirmedTotal} confirmed, ${stillPending.length} pending, ${outcomes.proxyAutoArchived} proxy`,
            taskId: "email-classifier",
          });
          const { stagedOutcomes } = reconcileReport;
          if (
            stagedOutcomes.length > 0 &&
            !(yield* baseOutcomeStore.recordOutcomesInCommit(stagedOutcomes))
          ) {
            return yield* new ReconciliationCheckpointError({
              message:
                "An outcome changed during reconciliation; retry with a fresh snapshot",
            });
          }
          return consumed;
        })
      )
      .pipe(Effect.uninterruptible);

    return {
      aggregate,
      cursor: nextCursor,
      importedPredictions,
      manualCorrectionsConsumed: consumedCount,
      mode: config.mode,
      runId,
      status: "succeeded" as const,
    } satisfies EmailReconciliationResult;
  });

  if (!lockAcquired) {
    return yield* executePipeline;
  }

  return yield* executePipeline.pipe(
    Effect.ensuring(
      stateStore.releaseLock(lockKey, lockOwner).pipe(Effect.ignore)
    )
  );
});

export const noOpDryRunHistory = Effect.succeed(
  InboxHistory.of({
    observe: () => Effect.succeed(null),
  })
);
