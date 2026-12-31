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
      at: Schema.NullOr(Schema.FiniteFromString),
      blocks_run: Schema.Boolean,
      data: Schema.NullOr(Schema.fromJsonString(Run)),
      legacy_cutoff_in_future: Schema.Boolean,
      status: Schema.NullOr(
        Schema.Literals(["succeeded", "failed", "skipped-overlap"])
      ),
    })
  )
);
const staleAfterMs = 36 * 60 * 60 * 1000;

export const readTrainingAggregate = Effect.fnUntraced(function* (
  sql: Postgres["Service"]["sql"],
  now: number
) {
  const [latest] =
    yield* sql`SELECT r.data::text AS data, a.at::text AS at, a.status,
    COALESCE(a.status <> 'succeeded' AND (
      r.data IS NULL
      OR CASE WHEN a.published_seq IS NULL OR r.published_seq IS NULL
        THEN a.at >= r.completed_at
        ELSE a.published_seq > r.published_seq
      END
    ), false)
    OR COALESCE(legacy_audit.status <> 'succeeded' AND
      (legacy_run.completed_at IS NULL OR legacy_audit.at >= legacy_run.completed_at), false) AS blocks_run,
    COALESCE(legacy_run.completed_at > ${now}, false) AS legacy_cutoff_in_future
    FROM (VALUES (1)) AS anchor(n)
    LEFT JOIN LATERAL (
      SELECT r.data, r.completed_at, r.published_seq
      FROM model_reconciliation_runs r
      WHERE r.task_id = 'email-classifier' AND r.mode = 'live'
      ORDER BY r.published_seq DESC NULLS LAST, r.completed_at DESC, r.run_id COLLATE "C" DESC LIMIT 1
    ) r ON true
    LEFT JOIN LATERAL (
      SELECT at, status, published_seq
      FROM model_reconciliation_audit
      WHERE task_id = 'email-classifier' AND mode = 'live'
      ORDER BY published_seq DESC NULLS LAST, at DESC, id DESC LIMIT 1
    ) a ON true
    LEFT JOIN LATERAL (
      SELECT 1 AS present
      WHERE EXISTS (
        SELECT 1 FROM model_reconciliation_runs
        WHERE task_id = 'email-classifier' AND mode = 'live' AND published_seq IS NULL
      ) OR EXISTS (
        SELECT 1 FROM model_reconciliation_audit
        WHERE task_id = 'email-classifier' AND mode = 'live' AND published_seq IS NULL
      )
    ) legacy ON true
    LEFT JOIN LATERAL (
      SELECT completed_at FROM model_reconciliation_runs
      WHERE legacy.present = 1 AND task_id = 'email-classifier' AND mode = 'live'
      ORDER BY completed_at DESC LIMIT 1
    ) legacy_run ON true
    LEFT JOIN LATERAL (
      SELECT at, status FROM model_reconciliation_audit
      WHERE legacy.present = 1 AND task_id = 'email-classifier' AND mode = 'live'
        AND published_seq IS NULL
      ORDER BY at DESC, id DESC LIMIT 1
    ) legacy_audit ON true`.pipe(Effect.flatMap(rows));
  const run = latest?.data ?? null;
  const audit =
    latest && latest.at !== null && latest.status !== null
      ? { at: latest.at, status: latest.status }
      : undefined;
  const completed = run?.completedAt ?? null;
  const freshnessStatus = (): "empty" | "fresh" | "stale" => {
    if (completed === null) {
      return "empty";
    }
    return latest?.legacy_cutoff_in_future ||
      completed > now ||
      now - completed > staleAfterMs
      ? "stale"
      : "fresh";
  };
  const freshness = {
    horizonDays: run?.horizonDays ?? 7,
    lastCompletedRunAt: completed,
    staleAfterMs,
    status: freshnessStatus(),
  };
  return { audit, auditBlocksRun: latest?.blocks_run ?? false, freshness, run };
});
