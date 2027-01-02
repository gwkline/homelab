import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";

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
  HttpLocalShadowScorerLive,
  LocalShadowScorer,
  satisfiesAutoArchiveBoundary,
  STRICT_RESPOND_THRESHOLD,
} from "../src/shadow-eval.ts";
import { taskSpecs } from "../src/tasks.ts";

const day = 24 * hourMs;
const now = Date.UTC(2026, 7, 1, 12);

for (const userInfo of ["user:pass", "user", ":pass"]) {
  it.effect("rejects a local inference URL containing user information", () =>
    Effect.gen(function* rejectInferenceCredentials() {
      const result = yield* Effect.result(
        assertLocalInferenceUrl(`http://${userInfo}@localhost`)
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { code: "remote-forbidden" },
      });
    })
  );
}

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

const listenLoopback = (server: Server) =>
  Effect.acquireRelease(
    Effect.promise(() => {
      const listening = once(server, "listening");
      server.listen(0, "127.0.0.1");
      return listening;
    }),
    () => Effect.promise(() => server[Symbol.asyncDispose]())
  ).pipe(
    Effect.map(() => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        throw new Error("Expected a loopback TCP listener");
      }
      return `http://127.0.0.1:${address.port}`;
    })
  );

it.effect("rejects an out-of-range shadow HTTP probability", () =>
  Effect.gen(function* invalidHttpScores() {
    const url = yield* listenLoopback(
      createServer((request, response) => {
        request.resume();
        response.end(
          '{"label":"archive","probabilities":{"archive":1.5,"respond":-0.1}}'
        );
      })
    );
    const scorer = yield* LocalShadowScorer;
    const result = yield* Effect.result(
      scorer.score(url, {
        from: "sender@example.test",
        messageId: "score-fixture",
        snippet: "fixture",
        subject: "fixture",
      })
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { code: "parse" },
    });
  }).pipe(Effect.scoped, Effect.provide(HttpLocalShadowScorerLive))
);

for (const respondScore of [-0.1, Number.NEGATIVE_INFINITY]) {
  it(`does not auto-archive with invalid score ${respondScore}`, () => {
    const [row] = makeMatchedRows(1, candidateArtifact);
    if (row === undefined) {
      throw new Error("Missing fixture row");
    }
    expect(
      satisfiesAutoArchiveBoundary({
        ...row.prediction,
        predicted: "archive",
        respondScore,
      })
    ).toBe(false);
  });
}

const evaluateScores = (
  candidateResolved: readonly ResolvedPrediction[],
  currentResolved = makeMatchedRows(120, currentArtifact)
) =>
  evaluateEmailShadow({
    candidateArtifact,
    candidateResolved,
    currentArtifact,
    currentResolved,
    frozenSamples: makeFrozenSamples(40),
    horizonDays: 7,
    now,
    window: { from: now - 14 * day, through: now },
  }).comparison;

for (const invalidPair of [
  "disagreement",
  "before-candidate",
  "before-incumbent",
]) {
  it(`excludes an invalid shadow pair and blocks promotion: ${invalidPair}`, () => {
    const candidates = makeMatchedRows(120, candidateArtifact).map(
      (row, index) =>
        index === 0 && invalidPair === "before-candidate"
          ? { ...row, observedAt: row.prediction.predictedAt - 1 }
          : row
    );
    const incumbents = makeMatchedRows(120, currentArtifact).map(
      (row, index) => {
        if (index !== 0) {
          return row;
        }
        if (invalidPair === "disagreement") {
          return { ...row, actual: "archive" as const };
        }
        return invalidPair === "before-incumbent"
          ? { ...row, observedAt: row.prediction.predictedAt - 1 }
          : row;
      }
    );
    const comparison = evaluateScores(candidates, incumbents);
    expect(comparison.matchedEligibleCount).toBe(119);
    expect(comparison.promotionEligible).toBe(false);
  });
}

for (const respondScore of [null, Number.NaN, Number.POSITIVE_INFINITY]) {
  it(`counts missing score ${respondScore} and blocks promotion`, () => {
    const comparison = evaluateScores(
      makeMatchedRows(120, candidateArtifact).map((row) => ({
        ...row,
        prediction: { ...row.prediction, respondScore },
      }))
    );
    expect(comparison.candidate.missingScores).toBe(120);
    expect(comparison.promotionEligible).toBe(false);
  });
}

it("handles conflicting duplicate prediction IDs independently of arrival order", () => {
  const rows = makeMatchedRows(120, candidateArtifact);
  const [first] = rows;
  if (first === undefined) {
    throw new Error("Missing fixture row");
  }
  const duplicate = {
    ...first,
    prediction: { ...first.prediction, respondScore: null },
  };
  const comparison = evaluateScores([duplicate, ...rows]);
  expect(comparison).toEqual(evaluateScores([...rows, duplicate]));
  expect(comparison.blockReasons).toContain("duplicate-predictions");
});

it.effect("does not resend synthetic mail to a loopback redirect target", () =>
  Effect.gen(function* testRedirect() {
    let redirectedPosts = 0;
    const targetUrl = yield* listenLoopback(
      createServer((request, response) => {
        if (request.method === "POST") {
          redirectedPosts += 1;
        }
        request.resume();
        response.end(JSON.stringify({ label: "respond" }));
      })
    );
    let initialPosts = 0;
    const originUrl = yield* listenLoopback(
      createServer((request, response) => {
        if (request.method === "POST") {
          initialPosts += 1;
        }
        request.resume();
        response.writeHead(307, { location: targetUrl });
        response.end();
      })
    );
    const scorer = yield* LocalShadowScorer;
    const result = yield* Effect.result(
      scorer.score(originUrl, {
        from: "sender@example.test",
        messageId: "fixture-message",
        snippet: "Synthetic snippet",
        subject: "Synthetic subject",
      })
    );
    expect(initialPosts).toBe(1);
    expect(redirectedPosts).toBe(0);
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { code: "network" },
    });
  }).pipe(Effect.scoped, Effect.provide(HttpLocalShadowScorerLive))
);

it("excludes passing pairs predicted before the report window", () => {
  const result = evaluateEmailShadow({
    candidateArtifact,
    candidateResolved: makeMatchedRows(120, candidateArtifact),
    currentArtifact,
    currentResolved: makeMatchedRows(120, currentArtifact),
    frozenSamples: makeFrozenSamples(40),
    horizonDays: 7,
    now,
    window: { from: now - 2 * day, through: now },
  });
  expect(result.comparison.matchedEligibleCount).toBe(0);
  expect(result.comparison.promotionEligible).toBe(false);
});

it("matches only pairs whose two predictions and available outcomes fit the report window", () => {
  const from = now - 2 * day;
  const inputsFor = (
    artifact: ArtifactRecord,
    predictedTimes: readonly number[]
  ) =>
    makeMatchedRows(predictedTimes.length, artifact).map((row, index) => ({
      ...row,
      observedAt: index === 3 ? now + 1 : now,
      prediction: {
        ...row.prediction,
        predictedAt: predictedTimes[index] ?? from,
      },
    }));
  const { comparison } = evaluateEmailShadow({
    candidateArtifact,
    candidateResolved: inputsFor(candidateArtifact, [now, from, now + 1, from]),
    currentArtifact,
    currentResolved: inputsFor(currentArtifact, [from, from - 1, from, from]),
    frozenSamples: [],
    horizonDays: 7,
    now,
    window: { from, through: now },
  });
  expect(comparison.matchedEligibleCount).toBe(1);
  expect(comparison.promotionEligible).toBe(false);
});

it("passes paired shadow comparison on matched eligible rows when frozen, rolling, and baseline gates pass", () => {
  const result = evaluateEmailShadow({
    candidateArtifact,
    candidateResolved: makeMatchedRows(120, candidateArtifact),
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
  expect(result.comparison.candidate.missingScores).toBe(0);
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
