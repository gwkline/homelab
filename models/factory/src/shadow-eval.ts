// oxlint-disable max-classes-per-file -- LocalShadowScorer and its typed error form one local inference boundary.
import { Context, Effect, Layer, Result, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import type {
  AggregateGateResult,
  AggregateShadowComparison,
  AggregateShadowModelSummary,
} from "./aggregate-contract.ts";
import { toAggregateLineage } from "./aggregate-contract.ts";
import { compareBaseline, evaluateFrozen, evaluateRolling } from "./eval.ts";
import type { EvaluationSample, GateResult } from "./eval.ts";
import { advanceRollout, validateLineage } from "./promote.ts";
import type { ArtifactRecord } from "./promote.ts";
import {
  newestTriagePredictions,
  respondRecallSamples,
  triageDrift,
} from "./reconcile.ts";
import type { ResolvedPrediction } from "./reconcile.ts";
import { TriageLabelSchema } from "./records.ts";
import type { Prediction, TriageLabel } from "./records.ts";
import type { TaskSpec } from "./specs.ts";
import { taskSpecs } from "./tasks.ts";

// Strict auto-archive safety boundary: P(respond) < 0.05 (never <= 0.05).
export const STRICT_RESPOND_THRESHOLD = 0.05;
const NEURAL_PREFIX = "neural-";

// oxlint-disable-next-line unicorn/throw-new-error -- TaggedError is a class factory, not a constructor.
export class LocalInferenceError extends Schema.TaggedError<LocalInferenceError>()(
  "LocalInferenceError",
  {
    code: Schema.Literals(["remote-forbidden", "network", "parse"]),
    message: Schema.String,
  }
) {}

const isPrivateIpv4 = (host: string): boolean => {
  const parts = host.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return false;
  }
  const [a = 0, b = 0] = parts;
  return (
    a === 127 ||
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31)
  );
};

// Strictly allow only local loopback, cluster-local .svc DNS, or RFC1918
// addresses. Rejects remote/paid third-party inference providers.
export const assertLocalInferenceUrl = (
  rawUrl: string
): Effect.Effect<URL, LocalInferenceError> =>
  Effect.gen(function* checkLocalUrl() {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return yield* new LocalInferenceError({
        code: "remote-forbidden",
        message: "Invalid local inference URL",
      });
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return yield* new LocalInferenceError({
        code: "remote-forbidden",
        message: `Unsupported inference protocol: ${parsed.protocol}`,
      });
    }
    const host = parsed.hostname.toLowerCase();
    const isLocalHost =
      host === "localhost" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".svc") ||
      host.endsWith(".svc.cluster.local") ||
      isPrivateIpv4(host);
    if (!isLocalHost) {
      return yield* new LocalInferenceError({
        code: "remote-forbidden",
        message: `Refusing non-local inference endpoint host "${host}"`,
      });
    }
    return parsed;
  });

export interface ShadowScoreInput {
  readonly from: string;
  readonly messageId: string;
  readonly snippet: string;
  readonly subject: string;
}

export interface ShadowScoreOutput {
  readonly modelVersion: string;
  readonly pArchive: number | null;
  readonly pRespond: number | null;
  readonly predicted: TriageLabel;
}

export interface LocalShadowScorerShape {
  readonly score: (
    endpointUrl: string,
    input: ShadowScoreInput
  ) => Effect.Effect<ShadowScoreOutput, LocalInferenceError>;
}

export class LocalShadowScorer extends Context.Service<
  LocalShadowScorer,
  LocalShadowScorerShape
>()("homelab/model-factory/LocalShadowScorer") {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isTriageLabel = Schema.is(TriageLabelSchema);

export const HttpLocalShadowScorerLive = Layer.effect(
  LocalShadowScorer,
  Effect.gen(function* buildLocalScorer() {
    const http = yield* HttpClient.HttpClient;
    return LocalShadowScorer.of({
      score: (endpointUrl, input) =>
        Effect.gen(function* scoreOne() {
          yield* assertLocalInferenceUrl(endpointUrl);
          const base = HttpClientRequest.make("POST")(endpointUrl).pipe(
            HttpClientRequest.setHeaders({
              "content-type": "application/json",
            })
          );
          const request = yield* HttpClientRequest.bodyJson(base, {
            from: input.from,
            snippet: input.snippet,
            subject: input.subject,
          }).pipe(
            Effect.mapError(
              () =>
                new LocalInferenceError({
                  code: "parse",
                  message: "Failed to encode local inference payload",
                })
            )
          );
          const response = yield* http.execute(request).pipe(
            Effect.timeout("10 seconds"),
            Effect.mapError(
              (error) =>
                new LocalInferenceError({
                  code: "network",
                  message: `Local inference request failed: ${String(error._tag)}`,
                })
            )
          );
          if (response.status < 200 || response.status >= 300) {
            return yield* new LocalInferenceError({
              code: "network",
              message: `Local inference returned HTTP ${response.status}`,
            });
          }
          const bodyText = yield* response.text.pipe(
            Effect.mapError(
              () =>
                new LocalInferenceError({
                  code: "parse",
                  message: "Local inference body read failed",
                })
            )
          );
          const parsed: unknown = yield* Schema.decodeEffect(
            Schema.fromJsonString(Schema.Unknown)
          )(bodyText).pipe(
            Effect.mapError(
              () =>
                new LocalInferenceError({
                  code: "parse",
                  message: "Local inference returned invalid JSON",
                })
            )
          );
          if (!isRecord(parsed) || !isTriageLabel(parsed.label)) {
            return yield* new LocalInferenceError({
              code: "parse",
              message: "Local inference response missing valid triage label",
            });
          }
          const probabilities = isRecord(parsed.probabilities)
            ? parsed.probabilities
            : {};
          const pArchive =
            typeof probabilities.archive === "number"
              ? probabilities.archive
              : null;
          const pRespond =
            typeof probabilities.respond === "number"
              ? probabilities.respond
              : null;
          const modelVersion =
            typeof parsed.model_version === "string" &&
            parsed.model_version !== ""
              ? parsed.model_version
              : "local-unknown";
          return {
            modelVersion,
            pArchive,
            pRespond,
            predicted: parsed.label,
          };
        }),
    });
  })
);

// Check whether a prediction satisfies the strict neural-only P(respond) < 0.05
// auto-archive safety boundary (keeping existing guard semantics intact).
export const satisfiesAutoArchiveBoundary = (prediction: Prediction): boolean =>
  prediction.predicted === "archive" &&
  (prediction.modelVersion ?? "").startsWith(NEURAL_PREFIX) &&
  prediction.respondScore !== null &&
  prediction.respondScore < STRICT_RESPOND_THRESHOLD;

export const toAggregateGateResults = (
  kind: "frozen" | "rolling",
  gates: readonly (
    | TaskSpec["frozenGates"][number]
    | TaskSpec["rollingGates"][number]
  )[],
  results: readonly GateResult[]
): readonly AggregateGateResult[] =>
  results.map((result, index) => {
    const gate = gates[index];
    return {
      count: result.count,
      interval: result.interval,
      kind,
      metric: result.metric,
      minLowerBound: gate?.minLowerBound ?? 0,
      minSamples: gate?.minSamples ?? 0,
      status: result.status,
    };
  });

const summarizeShadowModel = (
  artifact: ArtifactRecord,
  role: "current" | "candidate",
  rows: readonly ResolvedPrediction[],
  restoredMessageIds: ReadonlySet<string>,
  thresholds: readonly number[]
): AggregateShadowModelSummary => {
  const drift = triageDrift(rows, thresholds);
  let missingScores = 0;
  let missedReplies = 0;
  let falseArchives = 0;
  let inboxRestorations = 0;
  let inboxReductionCount = 0;

  for (const { actual, prediction } of rows) {
    if (prediction.respondScore === null) {
      missingScores += 1;
    }
    if (actual === "respond" && prediction.predicted !== "respond") {
      missedReplies += 1;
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

  const denominator = rows.length;
  return {
    artifactId: artifact.artifactId,
    falseArchives,
    inboxReductionCount,
    inboxReductionDenominator: denominator,
    inboxReductionRate:
      denominator === 0 ? null : inboxReductionCount / denominator,
    inboxRestorations,
    lineage: toAggregateLineage(artifact),
    matchedEligibleCount: rows.length,
    missedReplies,
    missingScores,
    modelVersion: artifact.modelVersion,
    perClass: drift.perClass,
    respondThresholds: drift.respondThresholds,
    role,
  };
};

export interface ShadowEvalInput {
  readonly candidateArtifact: ArtifactRecord;
  readonly candidateResolved: readonly ResolvedPrediction[];
  readonly currentArtifact: ArtifactRecord;
  readonly currentResolved: readonly ResolvedPrediction[];
  readonly frozenSamples: readonly EvaluationSample[];
  readonly horizonDays: number;
  readonly now: number;
  readonly restoredMessageIds?: ReadonlySet<string>;
  readonly spec?: TaskSpec;
  readonly thresholds?: readonly number[];
  readonly window: { readonly from: number; readonly through: number };
}

export interface ShadowEvalOutput {
  readonly comparison: AggregateShadowComparison;
  readonly frozenGates: readonly AggregateGateResult[];
  readonly rollingGates: readonly AggregateGateResult[];
}

const indexNewestByMessage = (
  rows: readonly ResolvedPrediction[],
  artifactId: string
): ReadonlyMap<string, ResolvedPrediction> => {
  const byMsg = new Map<string, ResolvedPrediction>();
  for (const row of rows) {
    if (row.prediction.artifactId !== artifactId) {
      continue;
    }
    const existing = byMsg.get(row.prediction.messageId);
    if (
      existing === undefined ||
      row.prediction.predictedAt > existing.prediction.predictedAt ||
      (row.prediction.predictedAt === existing.prediction.predictedAt &&
        row.prediction.id > existing.prediction.id)
    ) {
      byMsg.set(row.prediction.messageId, row);
    }
  }
  return byMsg;
};

const collectBlockReasons = (params: {
  readonly baselinePassed: boolean;
  readonly dedupedCandidateCount: number;
  readonly dedupedCurrentCount: number;
  readonly frozenPassed: boolean;
  readonly leakageDetected: boolean;
  readonly lineageValid: boolean;
  readonly matchedCount: number;
  readonly rollingPassed: boolean;
  readonly rolloutCheck: ReturnType<typeof advanceRollout>;
}): readonly string[] => {
  const reasons: string[] = [];
  if (params.leakageDetected) {
    reasons.push("leakage-detected");
  }
  if (
    params.dedupedCandidateCount !== params.matchedCount ||
    params.dedupedCurrentCount !== params.matchedCount
  ) {
    reasons.push("unmatched-predictions");
  }
  if (!params.lineageValid) {
    reasons.push("invalid-lineage");
  }
  if (!params.frozenPassed) {
    reasons.push("frozen-gates");
  }
  if (!params.rollingPassed) {
    reasons.push("rolling-gates");
  }
  if (!params.baselinePassed) {
    reasons.push("baseline");
  }
  if (Result.isFailure(params.rolloutCheck)) {
    const { failure } = params.rolloutCheck;
    if (!reasons.includes(failure)) {
      reasons.push(failure);
    }
  }
  return reasons;
};

export const evaluateEmailShadow = (
  input: ShadowEvalInput
): ShadowEvalOutput => {
  const spec = input.spec ?? taskSpecs["email-classifier"];
  const thresholds = [
    ...new Set([
      STRICT_RESPOND_THRESHOLD,
      ...(input.thresholds ?? [0.1, 0.2, 0.5]),
    ]),
  ].toSorted((a, b) => a - b);
  const restoredIds = input.restoredMessageIds ?? new Set<string>();

  // Deduplicate predictions per artifact+message, then intersect on identical
  // private eligible messageIds so current and candidate are compared on the
  // exact same rows.
  const currentByMsg = indexNewestByMessage(
    input.currentResolved,
    input.currentArtifact.artifactId
  );
  const candidateByMsg = indexNewestByMessage(
    input.candidateResolved,
    input.candidateArtifact.artifactId
  );

  const matchedIds = [...candidateByMsg.keys()]
    .filter((messageId) => currentByMsg.has(messageId))
    .toSorted();

  const matchedCurrent = matchedIds.flatMap((id) => {
    const row = currentByMsg.get(id);
    return row === undefined ? [] : [row];
  });
  const matchedCandidate = matchedIds.flatMap((id) => {
    const row = candidateByMsg.get(id);
    return row === undefined ? [] : [row];
  });

  // Leakage detection: reject if any frozen holdout subject overlaps with the
  // shadow/rolling eligible messages or if duplicate predictions snuck in.
  const frozenSubjectIds = new Set(
    input.frozenSamples
      .filter(({ source }) => source.kind === "frozen")
      .map(({ subjectId }) => subjectId)
  );
  const leakageDetected = matchedIds.some((messageId) =>
    frozenSubjectIds.has(messageId)
  );

  // Verify deduped predictions match the factory's newestTriagePredictions rule.
  const dedupedCandidate = newestTriagePredictions(
    matchedCandidate.map(({ prediction }) => prediction)
  );
  const dedupedCurrent = newestTriagePredictions(
    matchedCurrent.map(({ prediction }) => prediction)
  );

  const candidateSamples = respondRecallSamples(matchedCandidate);
  const currentSamples = respondRecallSamples(matchedCurrent);

  const rawFrozenGates = evaluateFrozen(spec, input.frozenSamples, input.now);
  const rawRollingGates = evaluateRolling(spec, candidateSamples, input.now);
  const baseline = compareBaseline(
    spec,
    candidateSamples,
    currentSamples,
    input.now
  );

  const frozenGates = toAggregateGateResults(
    "frozen",
    spec.frozenGates,
    rawFrozenGates
  );
  const rollingGates = toAggregateGateResults(
    "rolling",
    spec.rollingGates,
    rawRollingGates
  );

  // Evaluate shadow -> canary readiness using advanceRollout (read-only check;
  // never mutates or promotes in production).
  const targetStage =
    input.candidateArtifact.stage === "shadow" ? "canary" : "promote";
  const rolloutCheck = advanceRollout(
    spec,
    input.candidateArtifact,
    targetStage,
    {
      candidate: candidateSamples,
      frozen: input.frozenSamples,
      incumbent: {
        artifact: input.currentArtifact,
        samples: currentSamples,
      },
      now: input.now,
    }
  );
  const blockReasons = collectBlockReasons({
    baselinePassed: baseline.passed,
    dedupedCandidateCount: dedupedCandidate.length,
    dedupedCurrentCount: dedupedCurrent.length,
    frozenPassed: rawFrozenGates.every(({ status }) => status === "passed"),
    leakageDetected,
    lineageValid: validateLineage(
      spec,
      input.candidateArtifact,
      input.currentArtifact
    ),
    matchedCount: matchedIds.length,
    rollingPassed: rawRollingGates.every(({ status }) => status === "passed"),
    rolloutCheck,
  });

  const currentSummary = summarizeShadowModel(
    input.currentArtifact,
    "current",
    matchedCurrent,
    restoredIds,
    thresholds
  );
  const candidateSummary = summarizeShadowModel(
    input.candidateArtifact,
    "candidate",
    matchedCandidate,
    restoredIds,
    thresholds
  );

  return {
    comparison: {
      blockReasons,
      candidate: candidateSummary,
      current: currentSummary,
      leakageChecked: true,
      leakageDetected,
      matchedEligibleCount: matchedIds.length,
      pairedBaseline: {
        count: baseline.count,
        lowerDelta: baseline.lowerDelta,
        metric: spec.baselineComparison.metric,
        minDelta: spec.baselineComparison.minDelta,
        passed: baseline.passed,
      },
      promotionEligible: blockReasons.length === 0,
      window: {
        from: input.window.from,
        horizonDays: input.horizonDays,
        through: input.window.through,
      },
    },
    frozenGates,
    rollingGates,
  };
};
