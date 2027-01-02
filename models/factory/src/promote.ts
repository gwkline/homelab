import { Result, Schema } from "effect";

import {
  compareBaseline,
  evaluateFrozen,
  evaluateRolling,
  hourMs,
  rollingSamples,
} from "./eval.ts";
import type { EvaluationSample } from "./eval.ts";
import { EpochMs, NonEmpty, Probability, TaskIdSchema } from "./specs.ts";
import type { TaskSpec } from "./specs.ts";

const Digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));
const GitSha = Schema.String.check(
  Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u)
);
const StageSchema = Schema.Literals([
  "shadow",
  "canary",
  "promote",
  "rollback",
]);
const ArtifactMetricKey = Schema.Literals([
  "respond-recall",
  "rubric-score",
  "draft-accepted",
]);
const isArtifactMetricKey = Schema.is(ArtifactMetricKey);
const ArtifactMetrics = Schema.Record(NonEmpty, Probability).check(
  Schema.makeFilter(
    (metrics) =>
      Object.keys(metrics).every(isArtifactMetricKey) ||
      "Artifact metrics must use registered factory metric keys"
  )
);
const isArtifactMetrics = Schema.is(ArtifactMetrics);

export const ArtifactRecordSchema = Schema.Struct({
  artifactId: NonEmpty,
  createdAt: EpochMs,
  datasetDigest: Digest,
  gitSha: GitSha,
  metrics: ArtifactMetrics,
  modelVersion: NonEmpty,
  parentArtifactId: Schema.NullOr(NonEmpty),
  registryNamespace: NonEmpty,
  specDigest: Digest,
  stage: StageSchema,
  stageStartedAt: EpochMs,
  taskId: TaskIdSchema,
}).check(
  Schema.makeFilter(
    ({ artifactId, parentArtifactId, createdAt, stageStartedAt }) =>
      (artifactId !== parentArtifactId && createdAt <= stageStartedAt) ||
      "Invalid artifact lineage or stage timestamp"
  )
);

export type ArtifactRecord = typeof ArtifactRecordSchema.Type;
type Stage = typeof StageSchema.Type;

export const validateLineage = (
  spec: TaskSpec,
  artifact: ArtifactRecord,
  parent: ArtifactRecord | null
): boolean =>
  artifact.taskId === spec.id &&
  artifact.registryNamespace === spec.registry.namespace &&
  (parent === null
    ? artifact.parentArtifactId === null
    : artifact.parentArtifactId === parent.artifactId &&
      artifact.artifactId !== parent.artifactId &&
      parent.taskId === artifact.taskId &&
      parent.registryNamespace === artifact.registryNamespace &&
      parent.createdAt < artifact.createdAt);

export interface RolloutEvidence {
  readonly now: number;
  readonly frozen: readonly EvaluationSample[];
  readonly candidate: readonly EvaluationSample[];
  readonly incumbent: {
    readonly artifact: ArtifactRecord;
    readonly samples: readonly EvaluationSample[];
  } | null;
}

export interface AggregateRolloutEvidence {
  readonly now: number;
  readonly incumbent: { readonly artifact: ArtifactRecord } | null;
  readonly aggregate: {
    readonly assessedAt: number;
    readonly matchedEligibleCount: number;
    readonly promotionEligible: boolean;
    readonly frozenPassed: boolean;
    readonly rollingPassed: boolean;
    readonly baselinePassed: boolean;
  };
}

type RolloutFailure =
  | "invalid-transition"
  | "invalid-lineage"
  | "invalid-metrics"
  | "stage-window"
  | "stage-samples"
  | "frozen-gates"
  | "rolling-gates"
  | "baseline";

// oxlint-disable-next-line complexity -- Both evidence formats must pass the same ordered rollout checks.
export const advanceRollout = (
  spec: TaskSpec,
  artifact: ArtifactRecord,
  to: Stage,
  evidence: RolloutEvidence | AggregateRolloutEvidence
): Result.Result<ArtifactRecord, RolloutFailure> => {
  const { now, incumbent } = evidence;
  const from = artifact.stage;
  if (now < artifact.stageStartedAt || !Number.isSafeInteger(now)) {
    return Result.fail("stage-window");
  }
  if (!validateLineage(spec, artifact, incumbent?.artifact ?? null)) {
    return Result.fail("invalid-lineage");
  }
  if (!isArtifactMetrics(artifact.metrics)) {
    return Result.fail("invalid-metrics");
  }
  if (to === "rollback" && from !== "rollback") {
    return Result.succeed({ ...artifact, stage: to, stageStartedAt: now });
  }
  if (!(
    (from === "shadow" && to === "canary") ||
    (from === "canary" && to === "promote")
  )) {
    return Result.fail("invalid-transition");
  }

  const requirement = spec.rollout[from];
  if (now - artifact.stageStartedAt < requirement.minHours * hourMs) {
    return Result.fail("stage-window");
  }
  if ("aggregate" in evidence) {
    const { aggregate } = evidence;
    if (
      aggregate.assessedAt > now ||
      aggregate.assessedAt - artifact.stageStartedAt <
        requirement.minHours * hourMs
    ) {
      return Result.fail("stage-window");
    }
    if (aggregate.matchedEligibleCount < requirement.minSamples) {
      return Result.fail("stage-samples");
    }
    if (!aggregate.frozenPassed) {
      return Result.fail("frozen-gates");
    }
    if (!aggregate.rollingPassed) {
      return Result.fail("rolling-gates");
    }
    if (
      !aggregate.promotionEligible ||
      !aggregate.baselinePassed ||
      incumbent?.artifact.stage !== "promote"
    ) {
      return Result.fail("baseline");
    }
    return Result.succeed({ ...artifact, stage: to, stageStartedAt: now });
  }
  const { candidate, frozen } = evidence;
  const current = rollingSamples(
    candidate,
    artifact.stageStartedAt,
    now
  ).filter(
    ({ source }) =>
      source.kind === "reconciled" &&
      source.artifactId === artifact.artifactId &&
      (from === "canary"
        ? source.exposedAt > artifact.stageStartedAt
        : source.exposedAt >= artifact.stageStartedAt)
  );
  if (
    new Set(current.map(({ subjectId }) => subjectId)).size <
    requirement.minSamples
  ) {
    return Result.fail("stage-samples");
  }
  if (
    evaluateFrozen(spec, frozen, now).some(({ status }) => status !== "passed")
  ) {
    return Result.fail("frozen-gates");
  }
  const rolling = evaluateRolling(spec, current, now);
  if (rolling.some(({ status }) => status !== "passed")) {
    return Result.fail("rolling-gates");
  }
  if (
    evidence.incumbent !== null &&
    (evidence.incumbent.artifact.stage !== "promote" ||
      !compareBaseline(
        spec,
        current,
        evidence.incumbent.samples.filter(
          ({ source }) =>
            source.kind === "reconciled" &&
            source.artifactId === evidence.incumbent?.artifact.artifactId
        ),
        now
      ).passed)
  ) {
    return Result.fail("baseline");
  }

  const metrics = Object.fromEntries(
    rolling.flatMap(({ metric, interval }) =>
      interval === null ? [] : [[metric, interval.estimate]]
    )
  );
  if (!isArtifactMetrics(metrics)) {
    return Result.fail("invalid-metrics");
  }
  return Result.succeed({
    ...artifact,
    metrics,
    stage: to,
    stageStartedAt: now,
  });
};
