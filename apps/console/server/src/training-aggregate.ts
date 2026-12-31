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
      data: Schema.fromJsonString(Run),
    })
  )
);
const audits = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      at: Schema.FiniteFromString,
      status: Schema.Literals(["succeeded", "failed", "skipped-overlap"]),
    })
  )
);
const staleAfterMs = 36 * 60 * 60 * 1000;

export const readTrainingAggregate = Effect.fnUntraced(function* (
  sql: Postgres["Service"]["sql"],
  now: number
) {
  const latest = yield* sql`SELECT r.data::text AS data
    FROM model_reconciliation_runs r
    WHERE r.task_id = 'email-classifier' AND r.mode = 'live'
    ORDER BY r.completed_at DESC, r.published_seq DESC NULLS LAST, r.run_id COLLATE "C" DESC LIMIT 1`.pipe(
    Effect.flatMap(rows)
  );
  const auditRows = yield* sql`SELECT at::text AS at, status
    FROM model_reconciliation_audit
    WHERE task_id = 'email-classifier' AND mode = 'live'
    ORDER BY at DESC, id DESC LIMIT 1`.pipe(Effect.flatMap(audits));
  const run = latest[0]?.data ?? null;
  const [audit] = auditRows;
  const completed = run?.completedAt ?? null;
  const freshnessStatus = (): "empty" | "fresh" | "stale" => {
    if (completed === null) {
      return "empty";
    }
    return completed > now || now - completed > staleAfterMs
      ? "stale"
      : "fresh";
  };
  const freshness = {
    horizonDays: run?.horizonDays ?? 7,
    lastCompletedRunAt: completed,
    staleAfterMs,
    status: freshnessStatus(),
  };
  return { audit, freshness, run };
});
