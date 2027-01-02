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
  publicationReconciliationBlocker,
  ReconciliationAuditBlocker,
} from "@homelab/model-factory/aggregate-contract";
import type { Postgres } from "@homelab/pg/postgres";
import { Effect, Schema } from "effect";

// Identifiers, versions and block reasons are the model factory's own
// schemas, so every run its writer can publish decodes here. A narrower
// copy would show a valid run as a failed reconciliation.
const Provenance = {
  sourceId: EmailAggregateRunRecordSchema.fields.sourceId,
  sourceScope: EmailAggregateRunRecordSchema.fields.sourceScope,
};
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
  ...Provenance,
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
const Audit = Schema.Struct({
  at: Schema.FiniteFromString,
  ...Provenance,
  status: Schema.Literals(["succeeded", "failed", "skipped-overlap"]),
});
const audits = Schema.decodeUnknownEffect(Schema.Array(Audit));
// Timestamps come from the writer, which can run with an explicit cutoff or
// a clock that moved. The publication sequence is assigned by the database
// under one lock, so it is the order that cannot be argued with.
const Publication = Schema.Struct({
  blocker: Schema.NullOr(ReconciliationAuditBlocker),
  superseded: Schema.Boolean,
});
const publications = Schema.decodeUnknownEffect(Schema.Array(Publication));
const staleAfterMs = 36 * 60 * 60 * 1000;

export const reconciliationBlock = (
  audit: typeof Audit.Type | undefined,
  run: AggregateRun | null,
  publication: typeof Publication.Type | undefined
): "failed" | "pending" | undefined => {
  if (publication?.blocker) {
    return publication.blocker === "failed" ? "failed" : "pending";
  }
  if (
    !audit ||
    audit.at < (run?.completedAt ?? 0) ||
    audit.status === "succeeded"
  ) {
    return;
  }
  return audit.status === "failed" ? "failed" : "pending";
};

export const freshEvidence = (
  snapshot: Effect.Success<ReturnType<typeof readTrainingAggregate>>
) =>
  snapshot.freshness.status === "fresh" &&
  !reconciliationBlock(snapshot.audit, snapshot.run, snapshot.publication)
    ? snapshot.run
    : null;

export const readTrainingAggregate = Effect.fnUntraced(function* (
  sql: Postgres["Service"]["sql"],
  now: number,
  sourceId?: string
) {
  const latest = yield* sql`SELECT r.data::text AS data
    FROM model_reconciliation_runs r
    WHERE r.task_id = 'email-classifier' AND r.mode = 'live'
      AND r.source_scope = 'dedicated-personal'
      AND (${sourceId ?? null}::text IS NULL OR r.source_id = ${sourceId ?? null}::text)
    ORDER BY r.completed_at DESC, r.run_id DESC LIMIT 1`.pipe(
    Effect.flatMap(rows)
  );
  const run = latest[0]?.data ?? null;
  const selected = sourceId ?? run?.sourceId ?? null;
  const auditRows =
    yield* sql`SELECT at::text AS at, status, source_id AS "sourceId", source_scope AS "sourceScope"
    FROM model_reconciliation_audit
    WHERE task_id = 'email-classifier' AND mode = 'live'
      AND source_scope = 'dedicated-personal'
      AND (${selected}::text IS NULL OR source_id = ${selected}::text)
    ORDER BY at DESC, id DESC LIMIT 1`.pipe(Effect.flatMap(audits));
  const [audit] = auditRows;
  // A later publication replaces this run as evidence even when its cutoff
  // is older, and an unsuccessful attempt published after the run blocks it
  // even when its timestamp is earlier.
  const [publication] = run
    ? yield* sql`SELECT EXISTS (
        SELECT 1 FROM model_reconciliation_runs n
        WHERE n.task_id = r.task_id AND n.mode = 'live'
          AND n.source_scope = r.source_scope AND n.source_id = r.source_id
          AND n.published_seq > r.published_seq
      ) AS superseded,
      ${publicationReconciliationBlocker(sql, run.sourceId)} AS blocker
      FROM model_reconciliation_runs r
      WHERE r.source_id = ${run.sourceId} AND r.run_id = ${run.runId}`.pipe(
        Effect.flatMap(publications)
      )
    : [];
  const completed = run?.completedAt ?? null;
  const freshnessStatus = (): "empty" | "fresh" | "stale" => {
    if (completed === null) {
      return "empty";
    }
    return completed > now ||
      now - completed > staleAfterMs ||
      publication?.superseded !== false
      ? "stale"
      : "fresh";
  };
  const freshness = {
    horizonDays: run?.horizonDays ?? 7,
    lastCompletedRunAt: completed,
    staleAfterMs,
    status: freshnessStatus(),
  };
  return {
    audit,
    freshness,
    publication,
    run,
    sourceId: selected ?? audit?.sourceId ?? null,
  };
});
