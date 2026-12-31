// oxlint-disable max-classes-per-file -- The aggregate read contract, sanitization error, and service tag are one exported boundary.
import { Postgres } from "@homelab/pg/postgres";
import { Clock, Context, Effect, Layer, Ref, Schema } from "effect";
import type { SqlError } from "effect/sql/SqlError";

import type { ArtifactRecord } from "./promote.ts";
import { SourceIdSchema } from "./source-provenance.ts";
import type { SourceId } from "./source-provenance.ts";
import { EpochMs, NonEmpty, Probability } from "./specs.ts";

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
  metric: NonEmpty,
  minLowerBound: Probability,
  minSamples: Count,
  status: AggregateGateStatusSchema,
});
export type AggregateGateResult = typeof AggregateGateResultSchema.Type;

export const AggregateLineageSchema = Schema.Struct({
  artifactId: NonEmpty,
  createdAt: EpochMs,
  datasetDigest: Digest,
  gitSha: GitSha,
  modelVersion: NonEmpty,
  parentArtifactId: Schema.NullOr(NonEmpty),
  registryNamespace: NonEmpty,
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
  artifactId: NonEmpty,
  falseArchives: Count,
  inboxReductionCount: Count,
  inboxReductionDenominator: Count,
  inboxReductionRate: Rate,
  inboxRestorations: Count,
  lineage: AggregateLineageSchema,
  matchedEligibleCount: Count,
  missedReplies: Count,
  missingScores: Count,
  modelVersion: NonEmpty,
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
  metric: NonEmpty,
  minDelta: Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: -1 })),
  passed: Schema.Boolean,
});
export type AggregatePairedBaseline = typeof AggregatePairedBaselineSchema.Type;

export const AggregateShadowComparisonSchema = Schema.Struct({
  blockReasons: Schema.Array(NonEmpty),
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
  gmailHistoryId: Schema.NullOr(NonEmpty),
  horizonDays: Schema.Int.check(Schema.isBetween({ maximum: 365, minimum: 1 })),
  lastAttemptedRunAt: Schema.NullOr(EpochMs),
  lastCompletedRunAt: Schema.NullOr(EpochMs),
  staleAfterMs: Schema.Int.check(Schema.isGreaterThan(0)),
  status: Schema.Literals(["fresh", "stale", "empty"]),
});
export type AggregateFreshness = typeof AggregateFreshnessSchema.Type;

export const AggregateAuditEntrySchema = Schema.Struct({
  actor: NonEmpty,
  at: EpochMs,
  id: NonEmpty,
  mode: Schema.Literals(["dry-run", "live"]),
  runId: NonEmpty,
  sourceId: SourceIdSchema,
  sourceScope: Schema.Literal("dedicated-personal"),
  status: Schema.Literals(["succeeded", "failed", "skipped-overlap"]),
  summary: NonEmpty,
  taskId: Schema.Literal("email-classifier"),
});
export type AggregateAuditEntry = typeof AggregateAuditEntrySchema.Type;

export const EmailAggregateRunRecordSchema = Schema.Struct({
  candidateVersion: Schema.NullOr(NonEmpty),
  completedAt: EpochMs,
  coverage: Schema.Struct({
    confirmedCount: Count,
    coverageRate: Rate,
    eligiblePredictions: Count,
    pendingCount: Count,
    proxyCount: Count,
  }),
  currentVersion: Schema.NullOr(NonEmpty),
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
  runId: NonEmpty,
  schemaVersion: Schema.Literal(1),
  shadowComparison: Schema.NullOr(AggregateShadowComparisonSchema),
  sourceId: SourceIdSchema,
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
  sourceId: Schema.NullOr(SourceIdSchema),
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

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "access_token",
  "accessToken",
  "authorization",
  "body",
  "client_secret",
  "clientSecret",
  "from",
  "messageId",
  "message_id",
  "perSenderDomain",
  "refresh_token",
  "refreshToken",
  "senderDomain",
  "snippet",
  "subject",
  "threadId",
  "thread_id",
  "token",
]);

const PRIVATE_TEXT_PATTERNS = [
  /(?:[a-z0-9._%+-]+@[a-z0-9.-]+|ya29\.|1\/\/0[0-9a-z_-]+|Bearer\s+\S+)/iu,
  /(?:^|[^a-z0-9-])(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}(?![a-z0-9-])/iu,
  /(?:^|[^\p{L}\p{N}])(?:subject|(?:resent-)?(?:from|to|cc|bcc|date|sender|message-id)|reply-to|snippet|body|in-reply-to|references|delivered-to|return-path|received|mime-version|content-[a-z0-9-]+|list-[a-z0-9-]+|x-mailer)\s*:/iu,
];
const MAIL_ID_PATTERN = /(?:^|[^a-z0-9])[0-9a-f]{16,}(?![a-z0-9])/iu;
const JWT_SHAPE =
  /(?:^|[^a-z0-9_-])[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+(?![a-z0-9_-])/iu;
const DOTTED_VERSION =
  /^(?:[a-z][a-z0-9-]*(?:\.v|-v?)|v?)\d+(?:\.\d+)+(?:-(?:alpha|beta|rc|dev|preview)(?:[.-]?\d+)*)?$/iu;
const isDigest = Schema.is(Digest);
const isGitSha = Schema.is(GitSha);

const LINEAGE_HASH_FIELD =
  /^(?:lineage\.(?:current|candidate)|shadowComparison\.(?:current|candidate)\.lineage)\.(?<field>gitSha|datasetDigest|specDigest)$/u;
const isLineageHash = (path: string, value: string): boolean => {
  const field = LINEAGE_HASH_FIELD.exec(path)?.groups?.field;
  return field === "gitSha"
    ? isGitSha(value)
    : field !== undefined && isDigest(value);
};

const scanSanitized = (
  value: unknown,
  path: string
): AggregateSanitizationError | null => {
  if (typeof value === "string") {
    if (
      PRIVATE_TEXT_PATTERNS.some((pattern) => pattern.test(value)) ||
      (MAIL_ID_PATTERN.test(value) && !isLineageHash(path, value)) ||
      (JWT_SHAPE.test(value) && !DOTTED_VERSION.test(value))
    ) {
      return new AggregateSanitizationError({
        field: path,
        reason:
          "String value matches a private address, mail identifier, or credential pattern",
      });
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const violation = scanSanitized(value[index], `${path}[${index}]`);
      if (violation !== null) {
        return violation;
      }
    }
    return null;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      const nextPath = path === "" ? key : `${path}.${key}`;
      const isAllowedWindowFrom =
        nextPath === "shadowComparison.window.from" &&
        typeof entry === "number";
      if (FORBIDDEN_KEYS.has(key) && !isAllowedWindowFrom) {
        return new AggregateSanitizationError({
          field: nextPath,
          reason: `Forbidden private field "${key}" is not allowed in aggregate telemetry`,
        });
      }
      const violation = scanSanitized(entry, nextPath);
      if (violation !== null) {
        return violation;
      }
    }
  }
  return null;
};

const assertSanitized = <A>(
  decoded: A
): Effect.Effect<A, AggregateSanitizationError> => {
  const violation = scanSanitized(decoded, "");
  return violation === null ? Effect.succeed(decoded) : Effect.fail(violation);
};

export const assertSanitizedAggregate = (record: EmailAggregateRunRecord) =>
  Schema.decodeUnknownEffect(EmailAggregateRunRecordSchema)(record).pipe(
    Effect.flatMap(assertSanitized)
  );

export const sanitizeAggregateAuditEntry = (entry: AggregateAuditEntry) =>
  Schema.decodeUnknownEffect(AggregateAuditEntrySchema)(entry).pipe(
    Effect.flatMap((decoded) =>
      assertSanitized({
        ...decoded,
        actor:
          decoded.actor === "email-reconciler"
            ? "email-reconciler"
            : "operator",
      })
    )
  );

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
const DEFAULT_STALE_AFTER_MS = 36 * 60 * 60 * 1000;
const DEFAULT_HORIZON_DAYS = 7;

const runJson = Schema.fromJsonString(EmailAggregateRunRecordSchema);
const decodeRunRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ data: runJson }))
);
const decodeAuditRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      actor: NonEmpty,
      at: Schema.FiniteFromString.pipe(Schema.decodeTo(EpochMs)),
      id: NonEmpty,
      mode: Schema.Literals(["dry-run", "live"]),
      run_id: NonEmpty,
      source_id: SourceIdSchema,
      source_scope: Schema.Literal("dedicated-personal"),
      status: Schema.Literals(["succeeded", "failed", "skipped-overlap"]),
      summary: NonEmpty,
      task_id: Schema.Literal("email-classifier"),
    })
  )
);

const computeFreshness = (
  lastRun: EmailAggregateRunRecord | null,
  audit: readonly AggregateAuditEntry[],
  now: number,
  staleAfterMs: number
): AggregateFreshness => {
  const lastCompletedRunAt = lastRun?.completedAt ?? null;
  const lastAttemptedRunAt = audit[0]?.at ?? lastCompletedRunAt;
  const horizonDays = lastRun?.horizonDays ?? DEFAULT_HORIZON_DAYS;
  let status: AggregateFreshness["status"] = "empty";
  if (lastCompletedRunAt !== null) {
    status = now - lastCompletedRunAt > staleAfterMs ? "stale" : "fresh";
  }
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

export const makePostgresAggregateReadStore = Effect.gen(
  function* makePostgresAggregateReadStore() {
    const { sql } = yield* Postgres;

    const readRuns = (limit: number, sourceId?: SourceId) =>
      (sourceId === undefined
        ? sql`SELECT data::text AS data
      FROM model_reconciliation_runs
      WHERE task_id = ${"email-classifier"}
        AND source_scope = ${"dedicated-personal"}
      ORDER BY completed_at DESC, run_id COLLATE "C" DESC
      LIMIT ${limit}`
        : sql`SELECT data::text AS data
      FROM model_reconciliation_runs
      WHERE task_id = ${"email-classifier"}
        AND source_scope = ${"dedicated-personal"}
        AND source_id = ${sourceId}
      ORDER BY completed_at DESC, run_id COLLATE "C" DESC
      LIMIT ${limit}`
      ).pipe(
        Effect.flatMap(decodeRunRows),
        Effect.flatMap(Effect.forEach(({ data }) => assertSanitized(data)))
      );

    const listAudit = (limit?: number, sourceId?: SourceId) => {
      const effectiveLimit = limit ?? DEFAULT_AUDIT_LIMIT;
      return (
        sourceId === undefined
          ? sql`SELECT id, run_id, task_id, source_id, source_scope, at::text AS at, mode, status, summary, actor
      FROM model_reconciliation_audit
      WHERE task_id = ${"email-classifier"}
        AND source_scope = ${"dedicated-personal"}
      ORDER BY at DESC, id DESC
      LIMIT ${effectiveLimit}`
          : sql`SELECT id, run_id, task_id, source_id, source_scope, at::text AS at, mode, status, summary, actor
      FROM model_reconciliation_audit
      WHERE task_id = ${"email-classifier"}
        AND source_scope = ${"dedicated-personal"}
        AND source_id = ${sourceId}
      ORDER BY at DESC, id DESC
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
        readRuns(1, sourceId).pipe(Effect.map((runs) => runs[0] ?? null)),
      readSnapshot: (options = {}) =>
        Effect.gen(function* readSnapshot() {
          const now = options.now ?? (yield* Clock.currentTimeMillis);
          const limit = options.limit ?? DEFAULT_RUN_LIMIT;
          const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
          const runs = yield* readRuns(limit, options.sourceId);
          const audit = yield* listAudit(DEFAULT_AUDIT_LIMIT, options.sourceId);
          const lastCompletedRun = runs[0] ?? null;
          return {
            audit,
            freshness: computeFreshness(
              lastCompletedRun,
              audit,
              now,
              staleAfterMs
            ),
            lastCompletedRun,
            runs,
            schemaVersion: 1 as const,
            sourceId: options.sourceId ?? null,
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
  readonly audit: readonly AggregateAuditEntry[];
  readonly runs: readonly EmailAggregateRunRecord[];
}

export const makeInMemoryAggregateReadStore = (
  initial?: InMemoryAggregateData
) =>
  Effect.gen(function* buildInMemoryAggregateReadStore() {
    const ref = yield* Ref.make<InMemoryAggregateData>(
      initial ?? { audit: [], runs: [] }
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
                  (sourceId === undefined || entry.sourceId === sourceId)
              )
              .toSorted((a, b) => b.at - a.at || b.id.localeCompare(a.id))
              .slice(0, effectiveLimit)
          )
        );
      },
      readLatestRun: (sourceId) =>
        Ref.get(ref).pipe(
          Effect.map(
            ({ runs }) =>
              runs
                .filter(
                  (run) =>
                    run.sourceScope === "dedicated-personal" &&
                    (sourceId === undefined || run.sourceId === sourceId)
                )
                .toSorted(
                  (a, b) =>
                    b.completedAt - a.completedAt ||
                    b.runId.localeCompare(a.runId)
                )[0] ?? null
          )
        ),
      readSnapshot: (options = {}) =>
        Effect.gen(function* readSnapshot() {
          const now = options.now ?? (yield* Clock.currentTimeMillis);
          const limit = options.limit ?? DEFAULT_RUN_LIMIT;
          const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
          const { audit, runs } = yield* Ref.get(ref);
          const sortedRuns = runs
            .filter(
              (run) =>
                run.sourceScope === "dedicated-personal" &&
                (options.sourceId === undefined ||
                  run.sourceId === options.sourceId)
            )
            .toSorted(
              (a, b) =>
                b.completedAt - a.completedAt || b.runId.localeCompare(a.runId)
            )
            .slice(0, limit);
          const sortedAudit = audit
            .filter(
              (entry) =>
                entry.sourceScope === "dedicated-personal" &&
                (options.sourceId === undefined ||
                  entry.sourceId === options.sourceId)
            )
            .toSorted((a, b) => b.at - a.at || b.id.localeCompare(a.id))
            .slice(0, DEFAULT_AUDIT_LIMIT);
          const lastCompletedRun = sortedRuns[0] ?? null;
          return {
            audit: sortedAudit,
            freshness: computeFreshness(
              lastCompletedRun,
              sortedAudit,
              now,
              staleAfterMs
            ),
            lastCompletedRun,
            runs: sortedRuns,
            schemaVersion: 1 as const,
            sourceId: options.sourceId ?? null,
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
