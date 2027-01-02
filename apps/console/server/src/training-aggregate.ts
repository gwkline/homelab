import {
  TrainingCoverage,
  TrainingGate,
  TrainingLineage,
  TrainingOutcomes,
  TrainingShadowComparison,
} from "@homelab/api/training";
import {
  AggregateGateResultSchema,
  AggregateLineageSchema,
  AggregatePairedBaselineSchema,
  AggregateShadowComparisonSchema,
  AggregateShadowModelSummarySchema,
  EmailAggregateRunRecordSchema,
  mainAuditBlocksReconciliation,
  mainReconciliationFields,
  mainReconciliationJoins,
  publicationReconciliationBlocker,
  ReconciliationAuditBlocker,
  reconciliationFreshness,
  RECONCILIATION_STALE_AFTER_MS,
} from "@homelab/model-factory/aggregate-contract";
import type { Postgres } from "@homelab/pg/postgres";
import { Effect, Schema } from "effect";

const Lineage = Schema.Struct({
  ...TrainingLineage.fields,
  ...AggregateLineageSchema.fields,
});
const Side = Schema.Struct({
  ...TrainingShadowComparison.fields.current.fields,
  artifactId: AggregateShadowModelSummarySchema.fields.artifactId,
  lineage: Lineage,
  modelVersion: AggregateShadowModelSummarySchema.fields.modelVersion,
});
const Gate = TrainingGate.mapFields((fields) => ({
  ...fields,
  metric: AggregateGateResultSchema.fields.metric,
}));
const Comparison = TrainingShadowComparison.mapFields((fields) => ({
  ...fields,
  blockReasons: AggregateShadowComparisonSchema.fields.blockReasons,
  candidate: Side,
  current: Side,
  pairedBaseline: Schema.Struct({
    ...fields.pairedBaseline.fields,
    metric: AggregatePairedBaselineSchema.fields.metric,
  }),
}));
const Run = Schema.Struct({
  candidateVersion: EmailAggregateRunRecordSchema.fields.candidateVersion,
  completedAt: Schema.Natural,
  coverage: TrainingCoverage,
  currentVersion: EmailAggregateRunRecordSchema.fields.currentVersion,
  frozenGates: Schema.Array(Gate),
  horizonDays: Schema.Int.check(Schema.isBetween({ maximum: 365, minimum: 1 })),
  lineage: Schema.Struct({
    candidate: Schema.NullOr(Lineage),
    current: Schema.NullOr(Lineage),
  }),
  lossAvailable: Schema.Literal(false),
  manualCorrectionsConsumed: Schema.Natural,
  mode: Schema.Literal("live"),
  outcomes: TrainingOutcomes,
  rollingGates: Schema.Array(Gate),
  runId: EmailAggregateRunRecordSchema.fields.runId,
  schemaVersion: Schema.Literal(1),
  shadowComparison: Schema.NullOr(Comparison),
  taskId: Schema.Literal("email-classifier"),
});
export type AggregateRun = typeof Run.Type;
export type AggregateLineage = typeof Lineage.Type;

const rows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...mainReconciliationFields,
      data: Schema.NullOr(Schema.fromJsonString(Run)),
      publication_blocker: Schema.NullOr(ReconciliationAuditBlocker),
    })
  )
);

export const readTrainingAggregate = Effect.fnUntraced(function* (
  sql: Postgres["Service"]["sql"],
  now: number
) {
  const [latest] = yield* sql`SELECT r.data::text AS data,
    mr.completed_at::text AS main_completed_at, ma.at::text AS main_audit_at, ma.status AS main_audit_status,
    CASE WHEN r.data IS NULL THEN NULLIF(a.status, 'succeeded')
      ELSE ${publicationReconciliationBlocker(sql)} END AS publication_blocker
    FROM (VALUES (1)) AS anchor(n)
    LEFT JOIN LATERAL (
      SELECT r.data, r.task_id, r.source_scope, r.completed_at, r.published_seq
      FROM model_reconciliation_runs r
      WHERE r.task_id = 'email-classifier' AND r.mode = 'live'
      ORDER BY r.published_seq DESC, r.completed_at DESC, r.run_id COLLATE "C" DESC LIMIT 1
    ) r ON true
    LEFT JOIN LATERAL (
      SELECT status
      FROM model_reconciliation_audit
      WHERE task_id = 'email-classifier' AND mode = 'live'
      ORDER BY published_seq DESC, at DESC, id DESC LIMIT 1
    ) a ON true
    ${mainReconciliationJoins(sql)}`.pipe(Effect.flatMap(rows));
  const run = latest?.data ?? null;
  const publicationBlocker = latest?.publication_blocker ?? null;
  const completed = run?.completedAt ?? null;
  const mainCompleted = latest?.main_completed_at ?? null;
  const freshness = {
    horizonDays: run?.horizonDays ?? 7,
    lastCompletedRunAt: completed,
    staleAfterMs: RECONCILIATION_STALE_AFTER_MS,
    status: reconciliationFreshness(
      completed,
      publicationBlocker !== null,
      latest,
      now
    ),
  };
  const futureOnly =
    completed !== null &&
    mainCompleted !== null &&
    Math.max(completed, mainCompleted) > now &&
    now - Math.min(completed, mainCompleted) <= RECONCILIATION_STALE_AFTER_MS &&
    publicationBlocker === null &&
    !mainAuditBlocksReconciliation(
      mainCompleted,
      latest?.main_audit_at ?? null,
      latest?.main_audit_status
    );
  return { freshness, futureOnly, publicationBlocker, run };
});
