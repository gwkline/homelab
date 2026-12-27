import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { assertSanitizedAggregate } from "../src/aggregate-contract.ts";
import { hourMs } from "../src/eval.ts";
import type { EvaluationSample } from "../src/eval.ts";
import type { ArtifactRecord } from "../src/promote.ts";
import type { ResolvedPrediction } from "../src/reconcile.ts";
import {
  assertLocalInferenceUrl,
  evaluateEmailShadow,
  satisfiesAutoArchiveBoundary,
  STRICT_RESPOND_THRESHOLD,
} from "../src/shadow-eval.ts";
import { taskSpecs } from "../src/tasks.ts";

const day = 24 * hourMs;
const now = Date.UTC(2026, 7, 1, 12);

const currentArtifact: ArtifactRecord = {
  artifactId: "email-v1",
  createdAt: now - 20 * day,
  datasetDigest: `sha256:${"a".repeat(64)}`,
  gitSha: "1".repeat(40),
  metrics: { "respond-recall": 0.9 },
  modelVersion: "neural-v1",
  parentArtifactId: null,
  registryNamespace: "personal-models/email-classifier",
  specDigest: `sha256:${"b".repeat(64)}`,
  stage: "promote",
  stageStartedAt: now - 15 * day,
  taskId: "email-classifier",
};

const candidateArtifact: ArtifactRecord = {
  ...currentArtifact,
  artifactId: "email-v2",
  createdAt: now - 10 * day,
  modelVersion: "neural-v2",
  parentArtifactId: currentArtifact.artifactId,
  stage: "shadow",
  stageStartedAt: now - 5 * day,
};

const makeFrozenSamples = (
  count: number,
  prefix = "holdout"
): readonly EvaluationSample[] =>
  Array.from({ length: count }, (_, index) => ({
    observedAt: Date.UTC(2026, 2, 1) + index * 1000,
    scores: { "respond-recall": 1 },
    source: { holdout: "email-classifier-holdout-v1", kind: "frozen" },
    subjectId: `${prefix}-${index}`,
  }));

const makeMatchedRows = (
  count: number,
  artifact: ArtifactRecord,
  options: {
    readonly missCount?: number;
    readonly missingScoreCount?: number;
    readonly prefix?: string;
  } = {}
): readonly ResolvedPrediction[] =>
  Array.from({ length: count }, (_, index) => {
    const miss = index < (options.missCount ?? 0);
    const missingScore = index < (options.missingScoreCount ?? 0);
    const predictedAt = candidateArtifact.stageStartedAt + (index + 1) * 1000;
    const msgId = `${options.prefix ?? "msg"}-${index}`;
    let respondScore: number | null = 0.92;
    if (missingScore) {
      respondScore = null;
    } else if (miss) {
      respondScore = 0.03;
    }
    return {
      actual: "respond",
      observedAt: predictedAt + day,
      prediction: {
        artifactId: artifact.artifactId,
        id: `${artifact.artifactId}-${msgId}`,
        messageId: msgId,
        modelVersion: artifact.modelVersion,
        predicted: miss ? "archive" : "respond",
        predictedAt,
        respondScore,
        senderDomain: "example.test",
        taskId: "email-classifier",
      },
    };
  });

it("passes paired shadow comparison on matched eligible rows when frozen, rolling, and baseline gates pass", () => {
  const result = evaluateEmailShadow({
    candidateArtifact,
    candidateResolved: makeMatchedRows(120, candidateArtifact, {
      missingScoreCount: 2,
    }),
    currentArtifact,
    currentResolved: makeMatchedRows(120, currentArtifact, { missCount: 2 }),
    frozenSamples: makeFrozenSamples(40),
    horizonDays: 7,
    now,
    spec: taskSpecs["email-classifier"],
    window: { from: now - 14 * day, through: now },
  });

  expect(result.comparison.blockReasons).toEqual([]);
  expect(result.comparison.promotionEligible).toBe(true);
  expect(result.comparison.leakageChecked).toBe(true);
  expect(result.comparison.leakageDetected).toBe(false);
  expect(result.comparison.matchedEligibleCount).toBe(120);
  expect(result.comparison.candidate.missingScores).toBe(2);
  expect(result.comparison.current.missedReplies).toBe(2);
  expect(result.comparison.current.falseArchives).toBe(2);
  expect(
    result.comparison.candidate.respondThresholds.some(
      ({ threshold }) => threshold === STRICT_RESPOND_THRESHOLD
    )
  ).toBe(true);

  // Aggregate sanitization must allow shadowComparison.window.from numeric timestamp.
  const sanitized = Effect.runSync(
    Effect.result(
      assertSanitizedAggregate({
        candidateVersion: candidateArtifact.modelVersion,
        completedAt: now,
        coverage: {
          confirmedCount: 120,
          coverageRate: 1,
          eligiblePredictions: 120,
          pendingCount: 0,
          proxyCount: 0,
        },
        currentVersion: currentArtifact.modelVersion,
        frozenGates: result.frozenGates,
        horizonDays: 7,
        lineage: { candidate: null, current: null },
        lossAvailable: false,
        manualCorrectionsConsumed: 0,
        mode: "live",
        outcomes: {
          confirmedFromHistory: 120,
          confirmedFromManualCorrection: 0,
          confirmedTotal: 120,
          denominators: {
            actualResponds: 120,
            autoArchivedProxies: 0,
            confirmedOutcomes: 120,
            eligiblePredictions: 120,
            scoredRespondPredictions: 118,
          },
          falseArchives: 0,
          inboxReductionCount: 0,
          inboxReductionDenominator: 120,
          inboxReductionRate: 0,
          inboxRestorations: 0,
          missedReplies: 0,
          missingRespondScores: 2,
          pendingInHorizon: 0,
          pendingUnknownHistory: 0,
          proxyAutoArchived: 0,
        },
        perClass: result.comparison.candidate.perClass,
        respondThresholds: result.comparison.candidate.respondThresholds,
        rollingGates: result.rollingGates,
        runId: "shadow-sanitize-1",
        schemaVersion: 1,
        shadowComparison: result.comparison,
        sourceId: "personal-mail-v1",
        sourceScope: "dedicated-personal",
        taskId: "email-classifier",
      })
    )
  );
  expect(sanitized._tag).toBe("Success");
});

it("rejects holdout leakage and blocks promotion on insufficient samples", () => {
  // Leakage: messageId overlaps with frozen holdout subjectId.
  const leaked = evaluateEmailShadow({
    candidateArtifact,
    candidateResolved: makeMatchedRows(40, candidateArtifact, {
      prefix: "holdout",
    }),
    currentArtifact,
    currentResolved: makeMatchedRows(40, currentArtifact, {
      prefix: "holdout",
    }),
    frozenSamples: makeFrozenSamples(40, "holdout"),
    horizonDays: 7,
    now,
    window: { from: now - 14 * day, through: now },
  });
  expect(leaked.comparison.leakageDetected).toBe(true);
  expect(leaked.comparison.promotionEligible).toBe(false);
  expect(leaked.comparison.blockReasons).toContain("leakage-detected");

  // Insufficient samples (< 30): blocks promotion with explicit reasons.
  const small = evaluateEmailShadow({
    candidateArtifact,
    candidateResolved: makeMatchedRows(10, candidateArtifact),
    currentArtifact,
    currentResolved: makeMatchedRows(10, currentArtifact),
    frozenSamples: makeFrozenSamples(40),
    horizonDays: 7,
    now,
    window: { from: now - 14 * day, through: now },
  });
  expect(small.comparison.promotionEligible).toBe(false);
  expect(small.comparison.blockReasons).toContain("rolling-gates");
  expect(small.comparison.blockReasons).toContain("baseline");
});

it.effect(
  "enforces strict P(respond) < 0.05 boundary and local-only inference URLs",
  () =>
    Effect.gen(function* testBoundaries() {
      const base = {
        artifactId: null,
        id: "p1",
        messageId: "m1",
        modelVersion: "neural-v1",
        predicted: "archive",
        predictedAt: now - day,
        senderDomain: "example.test",
        taskId: "email-classifier" as const,
      };
      expect(
        satisfiesAutoArchiveBoundary({ ...base, respondScore: 0.0499 })
      ).toBe(true);
      expect(
        satisfiesAutoArchiveBoundary({ ...base, respondScore: 0.05 })
      ).toBe(false);
      expect(
        satisfiesAutoArchiveBoundary({ ...base, respondScore: null })
      ).toBe(false);
      expect(
        satisfiesAutoArchiveBoundary({
          ...base,
          modelVersion: "classical-v1",
          respondScore: 0.01,
        })
      ).toBe(false);

      expect(
        (yield* Effect.result(
          assertLocalInferenceUrl("http://127.0.0.1:8080/predict")
        ))._tag
      ).toBe("Success");
      expect(
        (yield* Effect.result(
          assertLocalInferenceUrl(
            "http://email-classifier.email-agent.svc.cluster.local/predict"
          )
        ))._tag
      ).toBe("Success");
      expect(
        (yield* Effect.result(
          assertLocalInferenceUrl("https://api.openai.com/v1/responses")
        ))._tag
      ).toBe("Failure");
    })
);
