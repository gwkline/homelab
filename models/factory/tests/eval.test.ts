import { Effect, Result, Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  boundedMeanInterval,
  compareBaseline,
  evaluateFrozen,
  evaluateRolling,
  hourMs,
  wilsonInterval,
} from "../src/eval.ts";
import type { EvaluationSample } from "../src/eval.ts";
import {
  ArtifactRecordSchema,
  advanceRollout,
  validateLineage,
} from "../src/promote.ts";
import type { ArtifactRecord } from "../src/promote.ts";
import { decodeTaskSpec } from "../src/specs.ts";
import { taskSpecs } from "../src/tasks.ts";

const spec = taskSpecs["email-classifier"];
const [frozenGate] = spec.frozenGates;
const now = frozenGate.through + 20 * 24 * hourMs;
const count = 60;
const samples = (
  observedAt: number,
  score = 1,
  source?: EvaluationSample["source"]
): readonly EvaluationSample[] =>
  Array.from({ length: count }, (_, index) => ({
    subjectId: `message-${index}`,
    observedAt,
    source: source ?? {
      kind: "reconciled",
      artifactId: "candidate",
      exposedAt: observedAt,
    },
    scores: { "respond-recall": score },
  }));
const frozen = samples(frozenGate.from, 1, {
  kind: "frozen",
  holdout: frozenGate.holdout,
});

const artifact: ArtifactRecord = {
  artifactId: "candidate",
  taskId: spec.id,
  modelVersion: "v2",
  parentArtifactId: "baseline",
  datasetDigest: `sha256:${"a".repeat(64)}`,
  specDigest: `sha256:${"b".repeat(64)}`,
  gitSha: "c".repeat(40),
  registryNamespace: spec.registry.namespace,
  stage: "shadow",
  createdAt: now - 72 * hourMs,
  stageStartedAt: now - 72 * hourMs,
  metrics: {},
};
const baseline: ArtifactRecord = {
  ...artifact,
  artifactId: "baseline",
  parentArtifactId: null,
  modelVersion: "v1",
  stage: "promote",
  createdAt: artifact.createdAt - hourMs,
};

describe("declarative tasks", () => {
  it("loads the three validated private tasks", () => {
    expect(Object.keys(taskSpecs)).toEqual([
      "email-classifier",
      "gavin-review",
      "gavin-voice",
    ]);
    for (const task of Object.values(taskSpecs)) {
      expect(Effect.runSync(decodeTaskSpec(task))).toEqual(task);
      expect(task.sources.map(({ purpose }) => purpose)).toEqual([
        "training",
        "frozen",
        "rolling",
      ]);
      expect(task.registry.visibility).toBe("private");
      expect(task.rollout.stages).toEqual(["shadow", "canary", "promote"]);
    }
  });

  it("rejects empty sources, nonexistent holdouts, invalid thresholds and reversed time gates", () => {
    for (const invalid of [
      { ...spec, sources: [] },
      { ...spec, frozenGates: [{ ...frozenGate, holdout: "unknown" }] },
      { ...spec, frozenGates: [{ ...frozenGate, minLowerBound: 1.1 }] },
      {
        ...spec,
        frozenGates: [{ ...frozenGate, from: frozenGate.through + 1 }],
      },
      { ...spec, baselineComparison: { metric: "unknown", minDelta: 0 } },
    ]) {
      expect(Effect.runSync(Effect.result(decodeTaskSpec(invalid)))._tag).toBe(
        "Failure"
      );
    }
  });
});

describe("evaluation gates", () => {
  it("computes Wilson and bounded-mean intervals without overstating sparse evidence", () => {
    expect(wilsonInterval(50, 100)).toMatchObject({
      estimate: 0.5,
      count: 100,
    });
    expect(wilsonInterval(50, 100)?.lower).toBeCloseTo(0.4038);
    expect(wilsonInterval(50, 100)?.upper).toBeCloseTo(0.5962);
    expect(wilsonInterval(0, 0)).toBeNull();
    expect(wilsonInterval(5, 4)).toBeNull();
    expect(boundedMeanInterval([0.5, 0.5])).toEqual({
      estimate: 0.5,
      count: 2,
      lower: 0,
      upper: 1,
    });
    expect(boundedMeanInterval([2])).toBeNull();
    expect(boundedMeanInterval([])).toBeNull();
  });

  it("uses only its frozen holdout and exact time bounds", () => {
    expect(
      evaluateFrozen(spec, [...frozen, ...samples(now)], now)[0]
    ).toMatchObject({ count, status: "passed" });
    expect(evaluateFrozen(spec, [], now)[0]?.status).toBe("insufficient");
    expect(evaluateFrozen(spec, frozen, frozenGate.from - 1)[0]?.status).toBe(
      "insufficient"
    );
    expect(
      evaluateFrozen(
        spec,
        samples(frozenGate.from, 1, { kind: "frozen", holdout: "other" }),
        now
      )[0]?.status
    ).toBe("insufficient");
  });

  it("includes both rolling boundaries and rejects stale, future, duplicate and invalid samples", () => {
    const start = now - spec.rollingGates[0].windowHours * hourMs;
    expect(evaluateRolling(spec, samples(start), now)[0]).toMatchObject({
      count,
      status: "passed",
    });
    expect(evaluateRolling(spec, samples(now), now)[0]?.status).toBe("passed");
    expect(
      evaluateRolling(
        spec,
        [...frozen, ...samples(start - 1), ...samples(now + 1)],
        now
      )[0]?.status
    ).toBe("insufficient");
    expect(
      evaluateRolling(spec, [...samples(now), ...samples(now)], now)[0]?.status
    ).toBe("invalid");
    expect(evaluateRolling(spec, samples(now, 0.8), now)[0]?.status).toBe(
      "invalid"
    );
    expect(evaluateRolling(spec, samples(now, 0), now)[0]?.status).toBe(
      "below-threshold"
    );
  });

  it("compares only matched recent subjects against the incumbent confidence bound", () => {
    expect(
      compareBaseline(spec, samples(now), samples(now, 0), now)
    ).toMatchObject({ passed: true, count });
    expect(
      compareBaseline(spec, samples(now, 0), samples(now), now)
    ).toMatchObject({ passed: false, count });
    expect(compareBaseline(spec, samples(now), [], now)).toEqual({
      passed: false,
      lowerDelta: null,
      count: 0,
    });
    const unrelated = samples(now, 0).map((sample) => ({
      ...sample,
      subjectId: `other-${sample.subjectId}`,
    }));
    expect(compareBaseline(spec, samples(now), unrelated, now).count).toBe(0);
  });
});

describe("artifact rollout", () => {
  const incumbentScores = (at: number) =>
    samples(at, 0, {
      kind: "reconciled",
      artifactId: baseline.artifactId,
      exposedAt: at,
    });
  const evidence = {
    now,
    frozen,
    candidate: samples(now),
    incumbent: { artifact: baseline, samples: incumbentScores(now) },
  };

  it("checks private registry lineage and digests", () => {
    expect(Schema.is(ArtifactRecordSchema)(artifact)).toBe(true);
    expect(
      Schema.is(ArtifactRecordSchema)({ ...artifact, gitSha: "HEAD" })
    ).toBe(false);
    expect(
      Schema.is(ArtifactRecordSchema)({
        ...artifact,
        parentArtifactId: artifact.artifactId,
      })
    ).toBe(false);
    expect(validateLineage(spec, artifact, baseline)).toBe(true);
    expect(
      validateLineage(
        spec,
        { ...artifact, registryNamespace: "public" },
        baseline
      )
    ).toBe(false);
    expect(validateLineage(spec, artifact, null)).toBe(false);
  });

  it.each(["person@example.test", "custom-metric"])(
    "rejects unregistered metric key %s rather than carrying it into a promotion",
    (key) => {
      const assessedAt =
        artifact.stageStartedAt + spec.rollout.canary.minHours * hourMs;
      const dirty = {
        ...artifact,
        metrics: { [key]: 1 },
        stage: "canary" as const,
      };
      const result = advanceRollout(spec, dirty, "promote", {
        now: assessedAt,
        incumbent: { artifact: baseline },
        aggregate: {
          assessedAt,
          baselinePassed: true,
          frozenPassed: true,
          matchedEligibleCount: 120,
          promotionEligible: true,
          rollingPassed: true,
        },
      });
      expect(result).toEqual(Result.fail("invalid-metrics"));
      expect(Schema.is(ArtifactRecordSchema)(dirty)).toBe(false);
    }
  );

  it("advances only through shadow, canary and promote with fresh stage evidence, and supports rollback", () => {
    const canary = Result.getOrThrow(
      advanceRollout(spec, artifact, "canary", evidence)
    );
    expect(canary).toMatchObject({
      stage: "canary",
      stageStartedAt: now,
      metrics: { "respond-recall": 1 },
    });
    const later = now + spec.rollout.canary.minHours * hourMs;
    const promoted = Result.getOrThrow(
      advanceRollout(spec, canary, "promote", {
        ...evidence,
        now: later,
        candidate: samples(later),
        incumbent: { artifact: baseline, samples: incumbentScores(later) },
      })
    );
    expect(promoted.stage).toBe("promote");
    const rollback = Result.getOrThrow(
      advanceRollout(spec, promoted, "rollback", {
        ...evidence,
        now: later,
        frozen: [],
        candidate: [],
      })
    );
    expect(rollback.stage).toBe("rollback");
    expect(
      advanceRollout(spec, rollback, "canary", { ...evidence, now: later })
    ).toEqual(Result.fail("invalid-transition"));
  });

  it("does not reuse shadow evidence exposed at the canary transition timestamp", () => {
    const canary = Result.getOrThrow(
      advanceRollout(spec, artifact, "canary", evidence)
    );
    const later = now + spec.rollout.canary.minHours * hourMs;
    expect(
      advanceRollout(spec, canary, "promote", { ...evidence, now: later })
    ).toEqual(Result.fail("stage-samples"));
  });

  it("fails closed on skipped stages, inadequate windows, stale samples and failed gates", () => {
    expect(advanceRollout(spec, artifact, "promote", evidence)).toEqual(
      Result.fail("invalid-transition")
    );
    expect(
      advanceRollout(spec, artifact, "canary", { ...evidence, now: now - 1 })
    ).toEqual(Result.fail("stage-window"));
    expect(
      advanceRollout(spec, artifact, "canary", {
        ...evidence,
        candidate: samples(artifact.stageStartedAt - 1),
      })
    ).toEqual(Result.fail("stage-samples"));
    expect(
      advanceRollout(spec, artifact, "canary", {
        ...evidence,
        candidate: samples(now, 1, {
          kind: "reconciled",
          artifactId: artifact.artifactId,
          exposedAt: artifact.stageStartedAt - 1,
        }),
      })
    ).toEqual(Result.fail("stage-samples"));
    expect(
      advanceRollout(spec, artifact, "canary", { ...evidence, frozen: [] })
    ).toEqual(Result.fail("frozen-gates"));
    expect(
      advanceRollout(spec, artifact, "canary", {
        ...evidence,
        candidate: samples(now, 0),
      })
    ).toEqual(Result.fail("rolling-gates"));
    expect(
      advanceRollout(spec, artifact, "canary", {
        ...evidence,
        incumbent: { artifact: baseline, samples: [] },
      })
    ).toEqual(Result.fail("baseline"));
  });
});
