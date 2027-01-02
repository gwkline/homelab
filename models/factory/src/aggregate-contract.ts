// oxlint-disable max-classes-per-file -- The aggregate read contract, sanitization error, and service tag are one exported boundary.
import { Postgres } from "@homelab/pg/postgres";
import { Clock, Context, Effect, Layer, Ref, Schema } from "effect";
import type { SqlError } from "effect/sql/SqlError";

import type { ArtifactRecord } from "./promote.ts";
import { SourceIdSchema } from "./source-provenance.ts";
import type { SourceId } from "./source-provenance.ts";
import { EpochMs, NonEmpty, Probability } from "./specs.ts";

const DomainLike = /^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/iu;
const DottedVersion =
  /^(?:[a-z][a-z0-9-]*[.-])?v?\d+(?:\.\d+)+(?:-[a-z0-9.-]+)?(?:\+[a-z0-9.-]+)?$/iu;
const Identifier = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      !/^[a-f0-9]{16,}$/iu.test(value) &&
      (!/^[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]*$/iu.test(value) ||
        DottedVersion.test(value)) &&
      !/^ya29\./iu.test(value) &&
      (!DomainLike.test(value) || DottedVersion.test(value)),
    {
      description:
        "A public identifier, not a raw mail identifier, credential, or domain",
    }
  )
);
export const AggregateRunIdSchema = Identifier.check(
  Schema.isPattern(/^[\w][\w.-]{0,127}$/u)
);
const ArtifactId = Identifier.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,127}$/iu)
);
const ModelVersion = Identifier.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._+-]{0,127}$/iu)
);
const AggregateSourceId = SourceIdSchema;
const AuditId = Schema.String.check(Schema.isPattern(/^audit-[0-9a-f]{64}$/u));
const fixedVocabulary = (values: readonly string[]) =>
  Schema.String.check(Schema.makeFilter((value) => values.includes(value)));
const AuditSummary = fixedVocabulary([
  "reconciled",
  "skipped-overlap",
  "failed",
]);
const GateMetric = fixedVocabulary(["respond-recall"]);
const Registry = fixedVocabulary(["personal-models/email-classifier"]);
const BlockReason = fixedVocabulary([
  "baseline",
  "duplicate-predictions",
  "frozen-gates",
  "invalid-lineage",
  "invalid-metrics",
  "invalid-shadow-pairs",
  "invalid-transition",
  "leakage-detected",
  "missing-candidate-scores",
  "rolling-gates",
  "stage-samples",
  "stage-window",
  "unmatched-predictions",
]);
const Digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));
const GitSha = Schema.String.check(
  Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u)
);
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Rate = Schema.NullOr(Probability);

export const AggregateConfidenceIntervalSchema = Schema.Struct({
  count: Count,
  estimate: Probability,
  lower: Probability,
  upper: Probability,
});
export type AggregateConfidenceInterval =
  typeof AggregateConfidenceIntervalSchema.Type;

export const AggregateGateStatusSchema = Schema.Literals([
  "passed",
  "below-threshold",
  "insufficient",
  "invalid",
]);
export type AggregateGateStatus = typeof AggregateGateStatusSchema.Type;

export const AggregateGateResultSchema = Schema.Struct({
  count: Count,
  interval: Schema.NullOr(AggregateConfidenceIntervalSchema),
  kind: Schema.Literals(["frozen", "rolling"]),
  metric: GateMetric,
  minLowerBound: Probability,
  minSamples: Count,
  status: AggregateGateStatusSchema,
});
export type AggregateGateResult = typeof AggregateGateResultSchema.Type;

export const AggregateLineageSchema = Schema.Struct({
  artifactId: ArtifactId,
  createdAt: EpochMs,
  datasetDigest: Digest,
  gitSha: GitSha,
  modelVersion: ModelVersion,
  parentArtifactId: Schema.NullOr(ArtifactId),
  registryNamespace: Registry,
  specDigest: Digest,
  stage: Schema.Literals(["shadow", "canary", "promote", "rollback"]),
  stageStartedAt: EpochMs,
});
export type AggregateLineage = typeof AggregateLineageSchema.Type;

export const AggregateClassMetricsSchema = Schema.Struct({
  f1: Rate,
  falseNegative: Count,
  falsePositive: Count,
  precision: Rate,
  recall: Rate,
  truePositive: Count,
});
export type AggregateClassMetrics = typeof AggregateClassMetricsSchema.Type;

export const AggregatePerClassSchema = Schema.Struct({
  archive: AggregateClassMetricsSchema,
  "mark-read": AggregateClassMetricsSchema,
  respond: AggregateClassMetricsSchema,
});
export type AggregatePerClass = typeof AggregatePerClassSchema.Type;

export const AggregateRespondThresholdSchema = Schema.Struct({
  f1: Rate,
  falseNegative: Count,
  falsePositive: Count,
  missingScores: Count,
  precision: Rate,
  recall: Rate,
  scored: Count,
  threshold: Probability,
  truePositive: Count,
});
export type AggregateRespondThreshold =
  typeof AggregateRespondThresholdSchema.Type;

export const AggregateDenominatorsSchema = Schema.Struct({
  actualResponds: Count,
  autoArchivedProxies: Count,
  confirmedOutcomes: Count,
  eligiblePredictions: Count,
  scoredRespondPredictions: Count,
});
export type AggregateDenominators = typeof AggregateDenominatorsSchema.Type;

export const AggregateOutcomeBreakdownSchema = Schema.Struct({
  confirmedFromHistory: Count,
  confirmedFromManualCorrection: Count,
  confirmedTotal: Count,
  denominators: AggregateDenominatorsSchema,
  falseArchives: Count,
  inboxReductionCount: Count,
  inboxReductionDenominator: Count,
  inboxReductionRate: Rate,
  inboxRestorations: Count,
  missedReplies: Count,
  missingRespondScores: Count,
  pendingInHorizon: Count,
  pendingUnknownHistory: Count,
  proxyAutoArchived: Count,
});
export type AggregateOutcomeBreakdown =
  typeof AggregateOutcomeBreakdownSchema.Type;

export const AggregateShadowModelSummarySchema = Schema.Struct({
  artifactId: ArtifactId,
  falseArchives: Count,
  inboxReductionCount: Count,
  inboxReductionDenominator: Count,
  inboxReductionRate: Rate,
  inboxRestorations: Count,
  lineage: AggregateLineageSchema,
  matchedEligibleCount: Count,
  missedReplies: Count,
  missingScores: Count,
  modelVersion: ModelVersion,
  perClass: AggregatePerClassSchema,
  respondThresholds: Schema.Array(AggregateRespondThresholdSchema),
  role: Schema.Literals(["current", "candidate"]),
});
export type AggregateShadowModelSummary =
  typeof AggregateShadowModelSummarySchema.Type;

export const AggregatePairedBaselineSchema = Schema.Struct({
  count: Count,
  lowerDelta: Schema.NullOr(
    Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: -1 }))
  ),
  metric: GateMetric,
  minDelta: Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: -1 })),
  passed: Schema.Boolean,
});
export type AggregatePairedBaseline = typeof AggregatePairedBaselineSchema.Type;

export const AggregateShadowComparisonSchema = Schema.Struct({
  blockReasons: Schema.Array(BlockReason),
  candidate: AggregateShadowModelSummarySchema,
  current: AggregateShadowModelSummarySchema,
  leakageChecked: Schema.Boolean,
  leakageDetected: Schema.Boolean,
  matchedEligibleCount: Count,
  pairedBaseline: AggregatePairedBaselineSchema,
  promotionEligible: Schema.Boolean,
  window: Schema.Struct({
    from: EpochMs,
    horizonDays: Schema.Int.check(
      Schema.isBetween({ maximum: 365, minimum: 1 })
    ),
    through: EpochMs,
  }),
});
export type AggregateShadowComparison =
  typeof AggregateShadowComparisonSchema.Type;

export const AggregateFreshnessSchema = Schema.Struct({
  cursorPredictedAt: Schema.NullOr(EpochMs),
  gmailHistoryId: Schema.Null,
  horizonDays: Schema.Int.check(Schema.isBetween({ maximum: 365, minimum: 1 })),
  lastAttemptedRunAt: Schema.NullOr(EpochMs),
  lastCompletedRunAt: Schema.NullOr(EpochMs),
  staleAfterMs: Schema.Int.check(Schema.isGreaterThan(0)),
  status: Schema.Literals(["fresh", "stale", "empty"]),
});
export type AggregateFreshness = typeof AggregateFreshnessSchema.Type;

export const AggregateAuditEntrySchema = Schema.Struct({
  actor: fixedVocabulary(["email-reconciler", "operator"]),
  at: EpochMs,
  id: AuditId,
  mode: Schema.Literals(["dry-run", "live"]),
  runId: AggregateRunIdSchema,
  sourceId: AggregateSourceId,
  sourceScope: Schema.Literal("dedicated-personal"),
  status: Schema.Literals(["succeeded", "failed", "skipped-overlap"]),
  summary: AuditSummary,
  taskId: Schema.Literal("email-classifier"),
});
export type AggregateAuditEntry = typeof AggregateAuditEntrySchema.Type;

export const EmailAggregateRunRecordSchema = Schema.Struct({
  candidateVersion: Schema.NullOr(ModelVersion),
  completedAt: EpochMs,
  coverage: Schema.Struct({
    confirmedCount: Count,
    coverageRate: Rate,
    eligiblePredictions: Count,
    pendingCount: Count,
    proxyCount: Count,
  }),
  currentVersion: Schema.NullOr(ModelVersion),
  frozenGates: Schema.Array(AggregateGateResultSchema),
  horizonDays: Schema.Int.check(Schema.isBetween({ maximum: 365, minimum: 1 })),
  lineage: Schema.Struct({
    candidate: Schema.NullOr(AggregateLineageSchema),
    current: Schema.NullOr(AggregateLineageSchema),
  }),
  // Explicitly marks training loss curves unavailable so Console never invents them.
  lossAvailable: Schema.Literal(false),
  manualCorrectionsConsumed: Count,
  mode: Schema.Literals(["dry-run", "live"]),
  outcomes: AggregateOutcomeBreakdownSchema,
  perClass: AggregatePerClassSchema,
  respondThresholds: Schema.Array(AggregateRespondThresholdSchema),
  rollingGates: Schema.Array(AggregateGateResultSchema),
  runId: AggregateRunIdSchema,
  schemaVersion: Schema.Literal(1),
  shadowComparison: Schema.NullOr(AggregateShadowComparisonSchema),
  sourceId: AggregateSourceId,
  sourceScope: Schema.Literal("dedicated-personal"),
  taskId: Schema.Literal("email-classifier"),
});
export type EmailAggregateRunRecord = typeof EmailAggregateRunRecordSchema.Type;

export const EmailAggregateSnapshotSchema = Schema.Struct({
  audit: Schema.Array(AggregateAuditEntrySchema),
  freshness: AggregateFreshnessSchema,
  lastCompletedRun: Schema.NullOr(EmailAggregateRunRecordSchema),
  runs: Schema.Array(EmailAggregateRunRecordSchema),
  schemaVersion: Schema.Literal(1),
  sourceId: Schema.NullOr(AggregateSourceId),
  taskId: Schema.Literal("email-classifier"),
});
export type EmailAggregateSnapshot = typeof EmailAggregateSnapshotSchema.Type;

export const toAggregateLineage = (
  artifact: ArtifactRecord
): AggregateLineage => ({
  artifactId: artifact.artifactId,
  createdAt: artifact.createdAt,
  datasetDigest: artifact.datasetDigest,
  gitSha: artifact.gitSha,
  modelVersion: artifact.modelVersion,
  parentArtifactId: artifact.parentArtifactId,
  registryNamespace: artifact.registryNamespace,
  specDigest: artifact.specDigest,
  stage: artifact.stage,
  stageStartedAt: artifact.stageStartedAt,
});

// oxlint-disable-next-line unicorn/throw-new-error -- TaggedError is a class factory, not a constructor.
export class AggregateSanitizationError extends Schema.TaggedError<AggregateSanitizationError>()(
  "AggregateSanitizationError",
  {
    field: Schema.String,
    reason: Schema.String,
  }
) {}

const isRunId = Schema.is(AggregateRunIdSchema);
export const assertAggregateRunId = (
  runId: string
): Effect.Effect<string, AggregateSanitizationError> =>
  isRunId(runId)
    ? Effect.succeed(runId)
    : Effect.fail(
        new AggregateSanitizationError({
          field: "runId",
          reason: "Expected a public run identifier",
        })
      );

export const assertSanitizedAggregate = (record: EmailAggregateRunRecord) =>
  assertAggregateRunId(record.runId).pipe(
    Effect.flatMap(() =>
      Schema.decodeUnknownEffect(EmailAggregateRunRecordSchema)(record)
    )
  );

export const sanitizeAggregateAuditEntry = (entry: AggregateAuditEntry) =>
  Schema.decodeUnknownEffect(AggregateAuditEntrySchema)({
    ...entry,
    actor: entry.actor === "email-reconciler" ? "email-reconciler" : "operator",
  });

export interface AggregateReadOptions {
  readonly limit?: number;
  readonly now?: number;
  readonly sourceId?: SourceId;
  readonly staleAfterMs?: number;
}

export type AggregateReadError =
  | SqlError
  | Schema.SchemaError
  | AggregateSanitizationError;

export interface AggregateReadStoreShape {
  readonly listAudit: (
    limit?: number,
    sourceId?: SourceId
  ) => Effect.Effect<readonly AggregateAuditEntry[], AggregateReadError>;
  readonly readLatestRun: (
    sourceId?: SourceId
  ) => Effect.Effect<EmailAggregateRunRecord | null, AggregateReadError>;
  readonly readSnapshot: (
    options?: AggregateReadOptions
  ) => Effect.Effect<EmailAggregateSnapshot, AggregateReadError>;
}

export class AggregateReadStore extends Context.Service<
  AggregateReadStore,
  AggregateReadStoreShape
>()("homelab/model-factory/AggregateReadStore") {}

const DEFAULT_RUN_LIMIT = 20;
const DEFAULT_AUDIT_LIMIT = 50;
export const RECONCILIATION_STALE_AFTER_MS = 36 * 60 * 60 * 1000;
const DEFAULT_HORIZON_DAYS = 7;

const AuditStatus = AggregateAuditEntrySchema.fields.status;
export const ReconciliationAuditBlocker = Schema.Literals([
  "failed",
  "skipped-overlap",
]);
export const timeOrderedFields = {
  time_ordered_audit_at: Schema.NullOr(Schema.FiniteFromString),
  time_ordered_audit_status: Schema.NullOr(AuditStatus),
  time_ordered_completed_at: Schema.NullOr(Schema.FiniteFromString),
};

const runJson = Schema.fromJsonString(EmailAggregateRunRecordSchema);
const decodeRunRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...timeOrderedFields,
      data: runJson,
      publication_blocker: Schema.NullOr(ReconciliationAuditBlocker),
    })
  )
);
const decodeAuditRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      actor: NonEmpty,
      at: Schema.FiniteFromString.pipe(Schema.decodeTo(EpochMs)),
      id: AuditId,
      mode: Schema.Literals(["dry-run", "live"]),
      run_id: NonEmpty,
      source_id: AggregateSourceId,
      source_scope: Schema.Literal("dedicated-personal"),
      status: Schema.Literals(["succeeded", "failed", "skipped-overlap"]),
      summary: AuditSummary,
      task_id: Schema.Literal("email-classifier"),
    })
  )
);

export const timeOrderedJoins = (
  sql: Postgres["Service"]["sql"],
  sourceId?: SourceId
) => sql`
    LEFT JOIN LATERAL (
      SELECT r.completed_at
      FROM model_reconciliation_runs r
      WHERE r.task_id = 'email-classifier' AND r.mode = 'live'
        AND r.source_id = COALESCE(${sourceId ?? null}::text, r.source_id)
      ORDER BY r.completed_at DESC, r.run_id DESC LIMIT 1
    ) tr ON true
    LEFT JOIN LATERAL (
      SELECT at, status
      FROM model_reconciliation_audit
      WHERE task_id = 'email-classifier' AND mode = 'live'
        AND source_id = COALESCE(${sourceId ?? null}::text, source_id)
      ORDER BY at DESC, id DESC LIMIT 1
    ) ta ON true`;

export const publicationReconciliationBlocker = (
  sql: Postgres["Service"]["sql"],
  sourceId?: SourceId
) => sql`(
    SELECT b.status FROM model_reconciliation_audit b
    WHERE b.task_id = r.task_id AND b.source_scope = r.source_scope AND b.mode = 'live'
      AND b.source_id = COALESCE(${sourceId ?? null}::text, b.source_id)
      AND b.status <> 'succeeded'
      AND (b.published_seq > r.published_seq OR b.at >= r.completed_at)
    ORDER BY (b.status = 'failed') DESC, b.published_seq DESC LIMIT 1
  )`;

const cutoffIsFresh = (cutoff: number, now: number, staleAfterMs: number) =>
  cutoff <= now && now - cutoff <= staleAfterMs;

export const auditBlocksCutoff = (
  cutoff: number,
  auditAt: number | null,
  status: AggregateAuditEntry["status"] | null | undefined
) => auditAt !== null && auditAt >= cutoff && status !== "succeeded";

export const reconciliationFreshness = (
  publicationCutoff: number | null,
  publicationBlocker: boolean,
  timeOrdered:
    | {
        readonly time_ordered_completed_at: number | null;
        readonly time_ordered_audit_at: number | null;
        readonly time_ordered_audit_status:
          | AggregateAuditEntry["status"]
          | null;
      }
    | undefined,
  now: number,
  staleAfterMs = RECONCILIATION_STALE_AFTER_MS
): AggregateFreshness["status"] => {
  if (publicationCutoff === null) {
    return "empty";
  }
  const timeOrderedCutoff = timeOrdered?.time_ordered_completed_at ?? null;
  const timeOrderedAuditAt = timeOrdered?.time_ordered_audit_at ?? null;
  const timeOrderedFresh =
    timeOrderedCutoff !== null &&
    cutoffIsFresh(timeOrderedCutoff, now, RECONCILIATION_STALE_AFTER_MS) &&
    !auditBlocksCutoff(
      timeOrderedCutoff,
      timeOrderedAuditAt,
      timeOrdered?.time_ordered_audit_status
    );
  const publicationFresh =
    cutoffIsFresh(publicationCutoff, now, staleAfterMs) && !publicationBlocker;
  return timeOrderedFresh && publicationFresh ? "fresh" : "stale";
};

const computeFreshness = (
  lastRun: EmailAggregateRunRecord | null,
  audit: readonly AggregateAuditEntry[],
  status: AggregateFreshness["status"],
  staleAfterMs: number
): AggregateFreshness => {
  const lastCompletedRunAt = lastRun?.completedAt ?? null;
  const lastAttemptedRunAt = audit[0]?.at ?? lastCompletedRunAt;
  const horizonDays = lastRun?.horizonDays ?? DEFAULT_HORIZON_DAYS;
  return {
    cursorPredictedAt: null,
    gmailHistoryId: null,
    horizonDays,
    lastAttemptedRunAt,
    lastCompletedRunAt,
    staleAfterMs,
    status,
  };
};

const decodeSourceId = Schema.decodeUnknownEffect(
  Schema.UndefinedOr(AggregateSourceId)
);

const snapshotSourceId = (
  filter: SourceId | undefined,
  run: EmailAggregateRunRecord | null,
  audit: readonly AggregateAuditEntry[]
) =>
  filter === undefined ? null : (run?.sourceId ?? audit[0]?.sourceId ?? null);

export const makePostgresAggregateReadStore = Effect.gen(
  function* makePostgresAggregateReadStore() {
    const { sql } = yield* Postgres;

    const readRuns = (limit: number, sourceId?: SourceId) =>
      (sourceId === undefined
        ? sql`SELECT r.data::text AS data, ${publicationReconciliationBlocker(sql)} AS publication_blocker,
      tr.completed_at::text AS time_ordered_completed_at, ta.at::text AS time_ordered_audit_at, ta.status AS time_ordered_audit_status
      FROM model_reconciliation_runs r
      ${timeOrderedJoins(sql)}
      WHERE r.task_id = ${"email-classifier"}
        AND r.source_scope = ${"dedicated-personal"}
        AND r.mode = 'live'
      ORDER BY r.published_seq DESC, r.completed_at DESC, r.run_id COLLATE "C" DESC
      LIMIT ${limit}`
        : sql`SELECT r.data::text AS data, ${publicationReconciliationBlocker(sql, sourceId)} AS publication_blocker,
      tr.completed_at::text AS time_ordered_completed_at, ta.at::text AS time_ordered_audit_at, ta.status AS time_ordered_audit_status
      FROM model_reconciliation_runs r
      ${timeOrderedJoins(sql, sourceId)}
      WHERE r.task_id = ${"email-classifier"}
        AND r.source_scope = ${"dedicated-personal"}
        AND r.source_id = ${sourceId}
        AND r.mode = 'live'
      ORDER BY r.published_seq DESC, r.completed_at DESC, r.run_id COLLATE "C" DESC
      LIMIT ${limit}`
      ).pipe(Effect.flatMap(decodeRunRows));

    const listAudit = (limit?: number, sourceId?: SourceId) => {
      const effectiveLimit = limit ?? DEFAULT_AUDIT_LIMIT;
      return (
        sourceId === undefined
          ? sql`SELECT id, run_id, task_id, source_id, source_scope, at::text AS at, mode, status, summary, actor
      FROM model_reconciliation_audit
      WHERE task_id = ${"email-classifier"}
        AND source_scope = ${"dedicated-personal"}
        AND mode = 'live'
      ORDER BY published_seq DESC, model_reconciliation_audit.at DESC, id DESC
      LIMIT ${effectiveLimit}`
          : sql`SELECT id, run_id, task_id, source_id, source_scope, at::text AS at, mode, status, summary, actor
      FROM model_reconciliation_audit
      WHERE task_id = ${"email-classifier"}
        AND source_scope = ${"dedicated-personal"}
        AND source_id = ${sourceId}
        AND mode = 'live'
      ORDER BY published_seq DESC, model_reconciliation_audit.at DESC, id DESC
      LIMIT ${effectiveLimit}`
      ).pipe(
        Effect.flatMap(decodeAuditRows),
        Effect.flatMap(
          Effect.forEach((row) =>
            sanitizeAggregateAuditEntry({
              actor: row.actor,
              at: row.at,
              id: row.id,
              mode: row.mode,
              runId: row.run_id,
              sourceId: row.source_id,
              sourceScope: row.source_scope,
              status: row.status,
              summary: row.summary,
              taskId: row.task_id,
            })
          )
        )
      );
    };

    return AggregateReadStore.of({
      listAudit,
      readLatestRun: (sourceId) =>
        readRuns(1, sourceId).pipe(Effect.map((runs) => runs[0]?.data ?? null)),
      readSnapshot: (options = {}) =>
        Effect.gen(function* readSnapshot() {
          const now = options.now ?? (yield* Clock.currentTimeMillis);
          const limit = options.limit ?? DEFAULT_RUN_LIMIT;
          const staleAfterMs =
            options.staleAfterMs ?? RECONCILIATION_STALE_AFTER_MS;
          const sourceId = yield* decodeSourceId(options.sourceId);
          const runRows = yield* readRuns(limit, sourceId);
          const runs = runRows.map(({ data }) => data);
          const audit = yield* listAudit(DEFAULT_AUDIT_LIMIT, sourceId);
          const lastCompletedRun = runs[0] ?? null;
          const publicationBlocker = runRows[0]?.publication_blocker ?? null;
          return {
            audit,
            freshness: computeFreshness(
              lastCompletedRun,
              audit,
              reconciliationFreshness(
                lastCompletedRun?.completedAt ?? null,
                publicationBlocker !== null,
                runRows[0],
                now,
                staleAfterMs
              ),
              staleAfterMs
            ),
            lastCompletedRun,
            runs,
            schemaVersion: 1 as const,
            sourceId: snapshotSourceId(sourceId, lastCompletedRun, audit),
            taskId: "email-classifier" as const,
          };
        }),
    });
  }
);

export const PostgresAggregateReadStore = Layer.effect(
  AggregateReadStore,
  makePostgresAggregateReadStore
);

export interface InMemoryAggregateData {
  /** Audit publications in commit order, newest first. */
  readonly audit: readonly AggregateAuditEntry[];
  /** Number of audit publications already committed when each run was published. */
  readonly auditCountsByRun: ReadonlyMap<EmailAggregateRunRecord, number>;
  /** Publications in commit order, oldest first. */
  readonly runs: readonly EmailAggregateRunRecord[];
}

const latestTimestampAudit = (
  audit: readonly AggregateAuditEntry[],
  inScope: (entry: AggregateAuditEntry) => boolean
) => {
  let latest: AggregateAuditEntry | null = null;
  for (const entry of audit) {
    if (
      inScope(entry) &&
      (latest === null ||
        entry.at > latest.at ||
        (entry.at === latest.at && entry.id > latest.id))
    ) {
      latest = entry;
    }
  }
  return latest;
};

export const makeInMemoryAggregateReadStore = (
  initial?: InMemoryAggregateData
) =>
  Effect.gen(function* buildInMemoryAggregateReadStore() {
    const ref = yield* Ref.make<InMemoryAggregateData>(
      initial ?? { audit: [], auditCountsByRun: new Map(), runs: [] }
    );
    const service = AggregateReadStore.of({
      listAudit: (limit?: number, sourceId?: SourceId) => {
        const effectiveLimit = limit ?? DEFAULT_AUDIT_LIMIT;
        return Ref.get(ref).pipe(
          Effect.map(({ audit }) =>
            audit
              .filter(
                (entry) =>
                  entry.sourceScope === "dedicated-personal" &&
                  entry.mode === "live" &&
                  (sourceId === undefined || entry.sourceId === sourceId)
              )
              .slice(0, effectiveLimit)
          ),
          Effect.flatMap(Effect.forEach(sanitizeAggregateAuditEntry))
        );
      },
      readLatestRun: (sourceId) =>
        Ref.get(ref).pipe(
          Effect.map(
            ({ runs }) =>
              runs.findLast(
                (run) =>
                  run.sourceScope === "dedicated-personal" &&
                  run.mode === "live" &&
                  (sourceId === undefined || run.sourceId === sourceId)
              ) ?? null
          )
        ),
      readSnapshot: (options = {}) =>
        Effect.gen(function* readSnapshot() {
          const now = options.now ?? (yield* Clock.currentTimeMillis);
          const limit = options.limit ?? DEFAULT_RUN_LIMIT;
          const staleAfterMs =
            options.staleAfterMs ?? RECONCILIATION_STALE_AFTER_MS;
          const sourceId = yield* decodeSourceId(options.sourceId);
          const { audit, auditCountsByRun, runs } = yield* Ref.get(ref);
          const liveRuns = runs.filter(
            (run) =>
              run.sourceScope === "dedicated-personal" &&
              run.mode === "live" &&
              (sourceId === undefined || run.sourceId === sourceId)
          );
          const sortedRuns = liveRuns.toReversed().slice(0, limit);
          const inScope = (entry: AggregateAuditEntry) =>
            entry.sourceScope === "dedicated-personal" &&
            entry.mode === "live" &&
            (sourceId === undefined || entry.sourceId === sourceId);
          const sortedAudit = yield* Effect.forEach(
            audit.filter(inScope).slice(0, DEFAULT_AUDIT_LIMIT),
            sanitizeAggregateAuditEntry
          );
          const lastCompletedRun = sortedRuns[0] ?? null;
          let timeOrderedCutoff: number | null = null;
          for (const run of liveRuns) {
            if (
              timeOrderedCutoff === null ||
              run.completedAt > timeOrderedCutoff
            ) {
              timeOrderedCutoff = run.completedAt;
            }
          }
          const timeOrderedAudit = latestTimestampAudit(audit, inScope);
          const auditBlocksRun =
            lastCompletedRun !== null &&
            audit.some(
              (entry, index) =>
                inScope(entry) &&
                entry.status !== "succeeded" &&
                (audit.length - index >
                  (auditCountsByRun.get(lastCompletedRun) ?? 0) ||
                  entry.at >= lastCompletedRun.completedAt)
            );
          return {
            audit: sortedAudit,
            freshness: computeFreshness(
              lastCompletedRun,
              sortedAudit,
              reconciliationFreshness(
                lastCompletedRun?.completedAt ?? null,
                auditBlocksRun,
                {
                  time_ordered_audit_at: timeOrderedAudit?.at ?? null,
                  time_ordered_audit_status: timeOrderedAudit?.status ?? null,
                  time_ordered_completed_at: timeOrderedCutoff,
                },
                now,
                staleAfterMs
              ),
              staleAfterMs
            ),
            lastCompletedRun,
            runs: sortedRuns,
            schemaVersion: 1 as const,
            sourceId: snapshotSourceId(sourceId, lastCompletedRun, sortedAudit),
            taskId: "email-classifier" as const,
          };
        }),
    });
    return { ref, service };
  });

export const InMemoryAggregateReadStore = (initial?: InMemoryAggregateData) =>
  Layer.effect(
    AggregateReadStore,
    makeInMemoryAggregateReadStore(initial).pipe(
      Effect.map(({ service }) => service)
    )
  );
