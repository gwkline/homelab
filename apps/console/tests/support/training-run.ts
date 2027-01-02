import { Postgres } from "@homelab/pg/postgres";
import { Effect } from "effect";

import { encode, testOutcomes } from "./training-outcomes.ts";

export const trainingSourceId = "synthetic-source";

export const setTrainingSchemaVersion = (version: number) =>
  Effect.flatMap(
    Postgres,
    ({ sql }) =>
      sql`UPDATE model_reconciliation_runs
        SET data = jsonb_set(data, '{schemaVersion}', to_jsonb(${version}::int))
        WHERE source_id = ${trainingSourceId} AND run_id = 'test-run'`
  );

const trainingArtifacts = (completedAt: number) => {
  const createdAt = completedAt - 10 * 24 * 60 * 60 * 1000;
  const baseArtifact = {
    createdAt,
    datasetDigest: `sha256:${"a".repeat(64)}`,
    gitSha: "b".repeat(40),
    metrics: {},
    registryNamespace: "personal-models/email-classifier",
    specDigest: `sha256:${"c".repeat(64)}`,
    stageStartedAt: createdAt + 2,
    taskId: "email-classifier",
  };
  const current = {
    ...baseArtifact,
    artifactId: "current",
    modelVersion: "mock-v1",
    parentArtifactId: null,
    stage: "promote",
  };
  const candidate = {
    ...baseArtifact,
    artifactId: "candidate",
    createdAt: createdAt + 1,
    modelVersion: "mock-v2",
    parentArtifactId: "current",
    stage: "canary",
  };
  return { candidate, current };
};

export const writeTrainingArtifacts = (completedAt: number) =>
  Effect.gen(function* () {
    const { sql } = yield* Postgres;
    const { candidate, current } = trainingArtifacts(completedAt);
    for (const data of [current, candidate]) {
      yield* sql`INSERT INTO model_artifacts (id, data) VALUES (${data.artifactId}, ${encode(data)}::jsonb)`;
    }
  });

export const publishTrainingRun = (
  completedAt: number,
  at: number,
  matchedEligibleCount: number
) => {
  const { candidate, current } = trainingArtifacts(completedAt);
  const side = (lineage: typeof current | typeof candidate) => ({
    ...testOutcomes,
    artifactId: lineage.artifactId,
    lineage,
    matchedEligibleCount,
    missingScores: 0,
    modelVersion: lineage.modelVersion,
  });
  const gate = {
    count: 65,
    interval: { count: 65, estimate: 0.96, lower: 0.9, upper: 0.99 },
    metric: "respond-recall",
    minLowerBound: 0.8,
    minSamples: 30,
    status: "passed",
  };
  const run = {
    candidateVersion: candidate.modelVersion,
    completedAt: at,
    coverage: {
      confirmedCount: 65,
      coverageRate: 65 / 70,
      eligiblePredictions: 70,
      pendingCount: 5,
      proxyCount: 10,
    },
    currentVersion: current.modelVersion,
    frozenGates: [{ ...gate, kind: "frozen" }],
    from: "private-synthetic-from",
    horizonDays: 7,
    lineage: { candidate, current },
    lossAvailable: false,
    manualCorrectionsConsumed: 2,
    mode: "live",
    outcomes: testOutcomes,
    privatePath: "/private/synthetic",
    rollingGates: [{ ...gate, kind: "rolling" }],
    runId: "test-run",
    schemaVersion: 1,
    shadowComparison: {
      blockReasons: [],
      candidate: side(candidate),
      current: side(current),
      leakageChecked: true,
      leakageDetected: false,
      matchedEligibleCount,
      pairedBaseline: {
        count: 65,
        lowerDelta: -0.02,
        metric: "respond-recall",
        minDelta: -0.05,
        passed: true,
      },
      promotionEligible: true,
      window: { from: at - 10_000, horizonDays: 7, through: at },
    },
    sourceId: trainingSourceId,
    sourceScope: "dedicated-personal",
    subject: "private-synthetic-subject",
    taskId: "email-classifier",
  };
  return Effect.flatMap(
    Postgres,
    ({ sql }) =>
      sql`INSERT INTO model_reconciliation_runs (run_id, task_id, source_id, source_scope, completed_at, mode, data)
      VALUES (${run.runId}, ${run.taskId}, ${run.sourceId}, ${run.sourceScope}, ${at}, ${run.mode}, ${encode(run)}::jsonb)
      ON CONFLICT (source_id, run_id) DO UPDATE SET data = EXCLUDED.data, completed_at = EXCLUDED.completed_at`
  );
};
