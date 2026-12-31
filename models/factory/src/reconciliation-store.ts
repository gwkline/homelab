// oxlint-disable max-classes-per-file -- ReconciliationStateStore and its typed errors belong to one store module.
import { Buffer } from "node:buffer";

import type { PostgresError } from "@homelab/pg/errors";
import { Postgres } from "@homelab/pg/postgres";
import {
  Clock,
  Context,
  Effect,
  Exit,
  Layer,
  Ref,
  Schema,
  Semaphore,
} from "effect";
import type { SqlError } from "effect/sql/SqlError";

import {
  assertSanitizedAggregate,
  EmailAggregateRunRecordSchema,
  sanitizeAggregateAuditEntry,
} from "./aggregate-contract.ts";
import type {
  AggregateAuditEntry,
  AggregateSanitizationError,
  EmailAggregateRunRecord,
} from "./aggregate-contract.ts";
import { TriageLabelSchema } from "./records.ts";
import { SourceIdSchema } from "./source-provenance.ts";
import type { SourceId } from "./source-provenance.ts";
import { EpochMs, NonEmpty, TaskIdSchema } from "./specs.ts";
import type { TaskId } from "./specs.ts";

const runMapKey = (sourceId: SourceId, runId: string): string =>
  JSON.stringify([sourceId, runId]);

const ObservationPosition = Schema.Struct({
  id: Schema.String,
  predictedAt: EpochMs,
});
const ObservationRotation = Schema.Struct({
  after: ObservationPosition,
  through: ObservationPosition,
});
const RotationJson = Schema.fromJsonString(ObservationRotation);
const encodeRotation = Schema.encodeEffect(RotationJson);

export const compareObservationPosition = (
  left: typeof ObservationPosition.Type,
  right: typeof ObservationPosition.Type
): number =>
  left.predictedAt - right.predictedAt ||
  Buffer.compare(Buffer.from(left.id), Buffer.from(right.id));

export const GMAIL_HISTORY_ID_PATTERN = /^[1-9]\d*$/u;
export const GmailHistoryIdSchema = Schema.String.check(
  Schema.isPattern(GMAIL_HISTORY_ID_PATTERN)
);
const InputPrefixDigest = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u)
);

export const ReconciliationCursorSchema = Schema.Struct({
  cursorKey: NonEmpty,
  gmailHistoryId: Schema.NullOr(GmailHistoryIdSchema),
  inputLineOffset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  inputPrefixDigest: Schema.optionalKey(InputPrefixDigest),
  lastPredictedAt: EpochMs,
  lastPredictionId: Schema.String,
  lastRunId: NonEmpty,
  observationRotation: Schema.optionalKey(ObservationRotation),
  taskId: TaskIdSchema,
  updatedAt: EpochMs,
});
export type ReconciliationCursor = typeof ReconciliationCursorSchema.Type;

export const OutcomeCorrectionSchema = Schema.Struct({
  actor: NonEmpty,
  consumedAt: Schema.NullOr(EpochMs),
  consumedRunId: Schema.NullOr(NonEmpty),
  correctLabel: TriageLabelSchema,
  correctedAt: EpochMs,
  id: NonEmpty,
  idempotencyKey: NonEmpty,
  messageId: NonEmpty,
  predictionId: Schema.NullOr(NonEmpty),
  reason: Schema.String,
  source: NonEmpty,
  sourceId: SourceIdSchema,
  taskId: TaskIdSchema,
});
export type OutcomeCorrection = typeof OutcomeCorrectionSchema.Type;

export interface RetentionResult {
  readonly correctionsDeleted: number;
  readonly outcomesDeleted: number;
  readonly predictionsDeleted: number;
}

// oxlint-disable-next-line unicorn/throw-new-error -- TaggedError is a class factory, not a constructor.
export class ReconciliationCheckpointError extends Schema.TaggedError<ReconciliationCheckpointError>()(
  "ReconciliationCheckpointError",
  { message: Schema.String }
) {}

// oxlint-disable-next-line unicorn/throw-new-error -- TaggedError is a class factory, not a constructor.
export class ReconciliationPublicationError extends Schema.TaggedError<ReconciliationPublicationError>()(
  "ReconciliationPublicationError",
  { message: Schema.String }
) {}

const FUTURE_PUBLICATION_TOLERANCE_MS = 300_000;
const futurePublication = () =>
  new ReconciliationPublicationError({
    message:
      "Live reconciliation timestamp exceeds the 5-minute future-timestamp bound",
  });

const latestLivePublication = (
  run: EmailAggregateRunRecord,
  audit: AggregateAuditEntry | undefined
) => {
  const cutoff = run.mode === "live" ? run.completedAt : null;
  return audit?.mode === "live" ? Math.max(audit.at, cutoff ?? 0) : cutoff;
};

const duplicatePublication = Symbol("duplicate reconciliation publication");

interface CheckpointGuard {
  readonly allowInputOffsetReset?: boolean;
  readonly expectedCursor: ReconciliationCursor | null;
  readonly lockKey: string;
  readonly lockOwner: string;
}

const samePosition = (
  current: typeof ObservationPosition.Type | undefined,
  expected: typeof ObservationPosition.Type | undefined
): boolean =>
  current?.id === expected?.id &&
  current?.predictedAt === expected?.predictedAt;

const sameRotation = (
  current: ReconciliationCursor["observationRotation"],
  expected: ReconciliationCursor["observationRotation"]
): boolean =>
  samePosition(current?.after, expected?.after) &&
  samePosition(current?.through, expected?.through);

const sameCheckpoint = (
  current: ReconciliationCursor | null,
  expected: ReconciliationCursor | null
): boolean => {
  if (current === null || expected === null) {
    return current === expected;
  }
  return (
    current.lastRunId === expected.lastRunId &&
    current.updatedAt === expected.updatedAt &&
    current.lastPredictedAt === expected.lastPredictedAt &&
    current.lastPredictionId === expected.lastPredictionId &&
    current.gmailHistoryId === expected.gmailHistoryId &&
    current.inputLineOffset === expected.inputLineOffset &&
    current.inputPrefixDigest === expected.inputPrefixDigest &&
    sameRotation(current.observationRotation, expected.observationRotation)
  );
};

const checkpointRejected = () =>
  new ReconciliationCheckpointError({
    message:
      "Reconciliation lease expired, was lost, or the checkpoint changed or would regress",
  });

const isMonotonic = (
  current: ReconciliationCursor | null,
  next: ReconciliationCursor,
  allowInputOffsetReset = false
): boolean => {
  if (current === null) {
    return true;
  }
  const before = current.gmailHistoryId;
  const after = next.gmailHistoryId;
  return (
    (allowInputOffsetReset ||
      next.inputLineOffset >= current.inputLineOffset) &&
    compareObservationPosition(
      { id: next.lastPredictionId, predictedAt: next.lastPredictedAt },
      { id: current.lastPredictionId, predictedAt: current.lastPredictedAt }
    ) >= 0 &&
    (before === null ||
      !GMAIL_HISTORY_ID_PATTERN.test(before) ||
      (after !== null && BigInt(after) >= BigInt(before)))
  );
};

export type ReconciliationStoreError =
  | SqlError
  | PostgresError
  | Schema.SchemaError
  | AggregateSanitizationError
  | ReconciliationPublicationError
  | ReconciliationCheckpointError;

export interface ReconciliationStateStoreShape {
  readonly acquireLock: (
    lockKey: string,
    ownerRunId: string,
    now: number,
    ttlMs: number
  ) => Effect.Effect<boolean, ReconciliationStoreError>;
  readonly appendAudit: (
    entry: AggregateAuditEntry
  ) => Effect.Effect<boolean, ReconciliationStoreError>;
  readonly checkLivePublicationTime: (
    timestamp: number
  ) => Effect.Effect<void, ReconciliationStoreError>;
  readonly deleteByMessageId: (
    taskId: TaskId,
    messageId: string
  ) => Effect.Effect<RetentionResult, ReconciliationStoreError>;
  readonly getCursor: (
    taskId: TaskId,
    cursorKey: string
  ) => Effect.Effect<ReconciliationCursor | null, ReconciliationStoreError>;
  readonly hasAggregateRun: (
    sourceId: SourceId,
    runId: string
  ) => Effect.Effect<boolean, ReconciliationStoreError>;
  readonly listCorrections: (
    taskId: TaskId,
    sourceId: SourceId
  ) => Effect.Effect<readonly OutcomeCorrection[], ReconciliationStoreError>;
  readonly markCorrectionsConsumed: (
    ids: readonly string[],
    runId: string,
    consumedAt: number
  ) => Effect.Effect<number, ReconciliationStoreError>;
  readonly pruneBefore: (
    taskId: TaskId,
    beforeEpochMs: number
  ) => Effect.Effect<RetentionResult, ReconciliationStoreError>;
  readonly publishAggregateRun: (
    run: EmailAggregateRunRecord,
    audit?: AggregateAuditEntry
  ) => Effect.Effect<boolean, ReconciliationStoreError>;
  readonly recordCorrection: (
    correction: OutcomeCorrection
  ) => Effect.Effect<boolean, ReconciliationStoreError>;
  readonly releaseLock: (
    lockKey: string,
    ownerRunId: string
  ) => Effect.Effect<void, ReconciliationStoreError>;
  readonly saveCursor: (
    cursor: ReconciliationCursor,
    guard: CheckpointGuard
  ) => Effect.Effect<void, ReconciliationStoreError>;
  readonly withCommitBoundary: <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | ReconciliationStoreError, R>;
}

export class ReconciliationStateStore extends Context.Service<
  ReconciliationStateStore,
  ReconciliationStateStoreShape
>()("homelab/model-factory/ReconciliationStateStore") {}

const runJson = Schema.fromJsonString(EmailAggregateRunRecordSchema);
const encodeRun = Schema.encodeEffect(runJson);

const decodeCursorRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      cursor_key: NonEmpty,
      gmail_history_id: Schema.NullOr(Schema.String),
      input_line_offset: Schema.FiniteFromString.pipe(
        Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
      ),
      input_prefix_digest: Schema.optionalKey(Schema.NullOr(InputPrefixDigest)),
      last_predicted_at: Schema.FiniteFromString.pipe(Schema.decodeTo(EpochMs)),
      last_prediction_id: Schema.String,
      last_run_id: NonEmpty,
      observation_rotation: Schema.optionalKey(Schema.NullOr(RotationJson)),
      task_id: TaskIdSchema,
      updated_at: Schema.FiniteFromString.pipe(Schema.decodeTo(EpochMs)),
    })
  )
);

const decodeCorrectionRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      actor: NonEmpty,
      consumed_at: Schema.NullOr(
        Schema.FiniteFromString.pipe(Schema.decodeTo(EpochMs))
      ),
      consumed_run_id: Schema.NullOr(NonEmpty),
      correct_label: TriageLabelSchema,
      corrected_at: Schema.FiniteFromString.pipe(Schema.decodeTo(EpochMs)),
      id: NonEmpty,
      idempotency_key: NonEmpty,
      message_id: NonEmpty,
      prediction_id: Schema.NullOr(NonEmpty),
      reason: Schema.String,
      source: NonEmpty,
      source_id: SourceIdSchema,
      task_id: TaskIdSchema,
    })
  )
);

export const makePostgresReconciliationStateStore = Effect.gen(
  function* makePostgresReconciliationStateStore() {
    const { sql, transaction } = yield* Postgres;
    // Serialize sequence assignment for both kinds of publication through commit.
    const lockPublication = sql`SELECT pg_advisory_xact_lock(1824786491, 1)`;
    const checkLivePublicationTime = Effect.fnUntraced(
      function* checkPostgresPublicationTime(timestamp: number) {
        const [row] = yield* sql<{ allowed: boolean }>`SELECT
        ${timestamp}::bigint <= floor(extract(epoch FROM clock_timestamp()) * 1000) + ${FUTURE_PUBLICATION_TOLERANCE_MS}::integer AS allowed`;
        if (row?.allowed !== true) {
          return yield* futurePublication();
        }
      }
    );
    const insertAudit = (entry: AggregateAuditEntry) =>
      sql`INSERT INTO model_reconciliation_audit (id, run_id, task_id, source_id, source_scope, at, mode, status, summary, actor)
        VALUES (${entry.id}, ${entry.runId}, ${entry.taskId}, ${entry.sourceId}, ${entry.sourceScope}, ${entry.at}, ${entry.mode}, ${entry.status}, ${entry.summary}, ${entry.actor})
        ON CONFLICT (id) DO NOTHING RETURNING id`;

    return ReconciliationStateStore.of({
      acquireLock: (lockKey, ownerRunId, now, ttlMs) =>
        Effect.gen(function* acquireLock() {
          const expiresAt = now + ttlMs;
          const rows = yield* sql`
            INSERT INTO model_reconciliation_locks (lock_key, owner_run_id, acquired_at, expires_at)
            VALUES (${lockKey}, ${ownerRunId}, ${now}, ${expiresAt})
            ON CONFLICT (lock_key) DO UPDATE
            SET owner_run_id = EXCLUDED.owner_run_id,
                acquired_at = EXCLUDED.acquired_at,
                expires_at = EXCLUDED.expires_at
            WHERE model_reconciliation_locks.expires_at <= ${now}
            RETURNING lock_key`;
          return rows.length === 1;
        }),
      appendAudit: (input) =>
        transaction(
          Effect.gen(function* appendAudit() {
            const entry = yield* sanitizeAggregateAuditEntry(input);
            yield* lockPublication;
            if (entry.mode === "live") {
              yield* checkLivePublicationTime(entry.at);
            }
            const rows = yield* insertAudit(entry);
            return rows.length === 1;
          })
        ),
      checkLivePublicationTime,
      deleteByMessageId: (taskId, messageId) =>
        transaction(
          Effect.gen(function* deleteMessage() {
            const outcomes = yield* sql`
              DELETE FROM model_outcomes o
              USING model_predictions p
              WHERE o.id = p.id AND p.task_id = ${taskId} AND p.message_id = ${messageId}
              RETURNING o.id`;
            const corrections = yield* sql`
              DELETE FROM model_outcome_corrections
              WHERE task_id = ${taskId} AND message_id = ${messageId}
              RETURNING id`;
            yield* sql`
              DELETE FROM model_draft_edits d USING model_predictions p
              WHERE d.prediction_id = p.id AND p.task_id = ${taskId} AND p.message_id = ${messageId}`;
            const predictions = yield* sql`
              DELETE FROM model_predictions
              WHERE task_id = ${taskId} AND message_id = ${messageId}
              RETURNING id`;
            return {
              correctionsDeleted: corrections.length,
              outcomesDeleted: outcomes.length,
              predictionsDeleted: predictions.length,
            };
          })
        ),
      getCursor: (taskId, cursorKey) =>
        sql`SELECT task_id, cursor_key, last_predicted_at::text AS last_predicted_at,
            last_prediction_id, gmail_history_id,
            input_line_offset::text AS input_line_offset, input_prefix_digest, last_run_id,
            observation_rotation::text AS observation_rotation,
            updated_at::text AS updated_at
        FROM model_reconciliation_cursors
        WHERE task_id = ${taskId} AND cursor_key = ${cursorKey}`.pipe(
          Effect.flatMap(decodeCursorRows),
          Effect.map((rows) => {
            const [row] = rows;
            if (row === undefined) {
              return null;
            }
            return {
              cursorKey: row.cursor_key,
              gmailHistoryId: row.gmail_history_id,
              inputLineOffset: row.input_line_offset,
              ...(typeof row.input_prefix_digest === "string"
                ? { inputPrefixDigest: row.input_prefix_digest }
                : {}),
              lastPredictedAt: row.last_predicted_at,
              lastPredictionId: row.last_prediction_id,
              lastRunId: row.last_run_id,
              ...(row.observation_rotation === null ||
              row.observation_rotation === undefined
                ? {}
                : { observationRotation: row.observation_rotation }),
              taskId: row.task_id,
              updatedAt: row.updated_at,
            } satisfies ReconciliationCursor;
          })
        ),
      hasAggregateRun: (sourceId, runId) =>
        sql`SELECT run_id FROM model_reconciliation_runs
          WHERE source_id = ${sourceId} AND run_id = ${runId}`.pipe(
          Effect.map((rows) => rows.length > 0)
        ),
      listCorrections: (taskId, sourceId) =>
        sql`SELECT id, idempotency_key, task_id, message_id, prediction_id,
            correct_label, actor, source, source_id, reason,
            corrected_at::text AS corrected_at,
            consumed_at::text AS consumed_at, consumed_run_id
        FROM model_outcome_corrections
        WHERE task_id = ${taskId} AND source_id = ${sourceId}
        ORDER BY corrected_at ASC, id ASC`.pipe(
          Effect.flatMap(decodeCorrectionRows),
          Effect.map((rows) =>
            rows.map((row): OutcomeCorrection => ({
              actor: row.actor,
              consumedAt: row.consumed_at,
              consumedRunId: row.consumed_run_id,
              correctLabel: row.correct_label,
              correctedAt: row.corrected_at,
              id: row.id,
              idempotencyKey: row.idempotency_key,
              messageId: row.message_id,
              predictionId: row.prediction_id,
              reason: row.reason,
              source: row.source,
              sourceId: row.source_id,
              taskId: row.task_id,
            }))
          )
        ),
      markCorrectionsConsumed: (ids, runId, consumedAt) =>
        Effect.gen(function* markConsumed() {
          let updated = 0;
          for (const id of ids) {
            const rows = yield* sql`
              UPDATE model_outcome_corrections
              SET consumed_at = ${consumedAt}, consumed_run_id = ${runId}
              WHERE id = ${id} AND consumed_at IS NULL
              RETURNING id`;
            updated += rows.length;
          }
          return updated;
        }),
      pruneBefore: (taskId, beforeEpochMs) =>
        transaction(
          Effect.gen(function* prune() {
            const outcomes = yield* sql`
              DELETE FROM model_outcomes o
              USING model_predictions p
              WHERE o.id = p.id AND p.task_id = ${taskId} AND p.predicted_at < ${beforeEpochMs}
              RETURNING o.id`;
            const corrections = yield* sql`
              DELETE FROM model_outcome_corrections
              WHERE task_id = ${taskId} AND corrected_at < ${beforeEpochMs}
              RETURNING id`;
            yield* sql`
              DELETE FROM model_draft_edits d USING model_predictions p
              WHERE d.prediction_id = p.id AND p.task_id = ${taskId} AND p.predicted_at < ${beforeEpochMs}`;
            const predictions = yield* sql`
              DELETE FROM model_predictions
              WHERE task_id = ${taskId} AND predicted_at < ${beforeEpochMs}
              RETURNING id`;
            return {
              correctionsDeleted: corrections.length,
              outcomesDeleted: outcomes.length,
              predictionsDeleted: predictions.length,
            };
          })
        ),
      publishAggregateRun: (run, audit) =>
        transaction(
          Effect.gen(function* publishRun() {
            const sanitized = yield* assertSanitizedAggregate(run);
            const data = yield* encodeRun(sanitized);
            const entry =
              audit === undefined
                ? undefined
                : yield* sanitizeAggregateAuditEntry(audit);
            yield* lockPublication;
            const timestamp = latestLivePublication(sanitized, entry);
            if (timestamp !== null) {
              yield* checkLivePublicationTime(timestamp);
            }
            if (entry !== undefined) {
              yield* insertAudit(entry);
            }
            const rows = yield* sql`
            INSERT INTO model_reconciliation_runs (run_id, task_id, source_id, source_scope, completed_at, mode, data)
            VALUES (${sanitized.runId}, ${sanitized.taskId}, ${sanitized.sourceId}, ${sanitized.sourceScope}, ${sanitized.completedAt}, ${sanitized.mode}, ${data}::jsonb)
            ON CONFLICT (source_id, run_id) DO NOTHING RETURNING run_id`;
            if (entry !== undefined && rows.length === 0) {
              return yield* Effect.fail(duplicatePublication);
            }
            return rows.length === 1;
          })
        ).pipe(
          Effect.catchIf(
            (error) => error === duplicatePublication,
            () => Effect.succeed(false)
          )
        ),
      recordCorrection: (correction) =>
        Effect.gen(function* insertCorrection() {
          const valid = yield* Schema.decodeUnknownEffect(
            OutcomeCorrectionSchema
          )(correction);
          const rows = yield* sql`
            INSERT INTO model_outcome_corrections
              (id, idempotency_key, task_id, source_id, message_id, prediction_id, correct_label, actor, source, reason, corrected_at, consumed_at, consumed_run_id)
            VALUES
              (${valid.id}, ${valid.idempotencyKey}, ${valid.taskId}, ${valid.sourceId}, ${valid.messageId}, ${valid.predictionId}, ${valid.correctLabel}, ${valid.actor}, ${valid.source}, ${valid.reason}, ${valid.correctedAt}, ${valid.consumedAt}, ${valid.consumedRunId})
            ON CONFLICT (task_id, source_id, idempotency_key) DO NOTHING RETURNING id`;
          return rows.length === 1;
        }),
      releaseLock: (lockKey, ownerRunId) =>
        sql`DELETE FROM model_reconciliation_locks
        WHERE lock_key = ${lockKey} AND owner_run_id = ${ownerRunId}`.pipe(
          Effect.asVoid
        ),
      saveCursor: (
        cursor,
        { allowInputOffsetReset, expectedCursor, lockKey, lockOwner }
      ) =>
        Effect.gen(function* upsertCursor() {
          const valid = yield* Schema.decodeUnknownEffect(
            ReconciliationCursorSchema
          )(cursor);
          const rotation =
            valid.observationRotation === undefined
              ? null
              : yield* encodeRotation(valid.observationRotation);
          const expectedRotation =
            expectedCursor?.observationRotation === undefined
              ? null
              : yield* encodeRotation(expectedCursor.observationRotation);
          const rows = yield* sql`
            WITH owned_lease AS MATERIALIZED (
              SELECT expires_at FROM model_reconciliation_locks
              WHERE lock_key = ${lockKey} AND owner_run_id = ${lockOwner}
              FOR UPDATE
            )
            INSERT INTO model_reconciliation_cursors
              (task_id, cursor_key, last_predicted_at, last_prediction_id, gmail_history_id, input_line_offset, input_prefix_digest, last_run_id, updated_at, observation_rotation)
            SELECT
              ${valid.taskId}, ${valid.cursorKey}, ${valid.lastPredictedAt}::bigint,
              ${valid.lastPredictionId}, ${valid.gmailHistoryId}, ${valid.inputLineOffset}::bigint,
              ${valid.inputPrefixDigest ?? null}, ${valid.lastRunId}, ${valid.updatedAt}::bigint, ${rotation}::jsonb
            FROM owned_lease
            WHERE expires_at > floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
              AND (${valid.gmailHistoryId}::text IS NULL OR ${valid.gmailHistoryId}::text ~ '^[1-9][0-9]*$')
              AND (${expectedCursor === null}::boolean OR EXISTS (
                SELECT 1 FROM model_reconciliation_cursors
                WHERE task_id = ${valid.taskId} AND cursor_key = ${valid.cursorKey}
              ))
            ON CONFLICT (task_id, cursor_key) DO UPDATE
            SET last_predicted_at = EXCLUDED.last_predicted_at,
                last_prediction_id = EXCLUDED.last_prediction_id,
                gmail_history_id = EXCLUDED.gmail_history_id,
                input_line_offset = EXCLUDED.input_line_offset,
                input_prefix_digest = EXCLUDED.input_prefix_digest,
                last_run_id = EXCLUDED.last_run_id,
                updated_at = EXCLUDED.updated_at,
                observation_rotation = EXCLUDED.observation_rotation
            WHERE model_reconciliation_cursors.last_run_id = ${expectedCursor?.lastRunId ?? null}
              AND model_reconciliation_cursors.updated_at = ${expectedCursor?.updatedAt ?? null}
              AND model_reconciliation_cursors.last_predicted_at = ${expectedCursor?.lastPredictedAt ?? null}
              AND model_reconciliation_cursors.last_prediction_id = ${expectedCursor?.lastPredictionId ?? null}
              AND model_reconciliation_cursors.gmail_history_id IS NOT DISTINCT FROM ${expectedCursor?.gmailHistoryId ?? null}
              AND model_reconciliation_cursors.input_line_offset = ${expectedCursor?.inputLineOffset ?? null}
              AND model_reconciliation_cursors.input_prefix_digest IS NOT DISTINCT FROM ${expectedCursor?.inputPrefixDigest ?? null}
              AND model_reconciliation_cursors.observation_rotation IS NOT DISTINCT FROM ${expectedRotation}::jsonb
              AND (${allowInputOffsetReset === true}::boolean OR EXCLUDED.input_line_offset >= model_reconciliation_cursors.input_line_offset)
              AND (EXCLUDED.last_predicted_at, EXCLUDED.last_prediction_id COLLATE "C")
                >= (model_reconciliation_cursors.last_predicted_at, model_reconciliation_cursors.last_prediction_id COLLATE "C")
              AND CASE
                WHEN model_reconciliation_cursors.gmail_history_id IS NULL THEN TRUE
                WHEN model_reconciliation_cursors.gmail_history_id !~ '^[1-9][0-9]*$' THEN TRUE
                WHEN EXCLUDED.gmail_history_id ~ '^[1-9][0-9]*$'
                  THEN EXCLUDED.gmail_history_id::numeric >= model_reconciliation_cursors.gmail_history_id::numeric
                ELSE FALSE
              END
            RETURNING cursor_key`;
          if (rows.length !== 1) {
            return yield* checkpointRejected();
          }
        }),
      withCommitBoundary: (effect) => transaction(effect),
    });
  }
);

export const PostgresReconciliationStateStore = Layer.effect(
  ReconciliationStateStore,
  makePostgresReconciliationStateStore
);

interface LockEntry {
  readonly acquiredAt: number;
  readonly expiresAt: number;
  readonly ownerRunId: string;
}

export interface InMemoryReconciliationState {
  readonly audit: readonly AggregateAuditEntry[];
  readonly auditCountsByRun: ReadonlyMap<EmailAggregateRunRecord, number>;
  readonly corrections: ReadonlyMap<string, OutcomeCorrection>;
  readonly cursors: ReadonlyMap<string, ReconciliationCursor>;
  readonly locks: ReadonlyMap<string, LockEntry>;
  readonly runs: ReadonlyMap<string, EmailAggregateRunRecord>;
}

const initialMemoryState = (): InMemoryReconciliationState => ({
  audit: [],
  auditCountsByRun: new Map(),
  corrections: new Map(),
  cursors: new Map(),
  locks: new Map(),
  runs: new Map(),
});

type MemoryChange = (
  state: InMemoryReconciliationState
) => InMemoryReconciliationState;
const CommitUndo = Context.Reference<
  ReadonlyMap<Ref.Ref<InMemoryReconciliationState>, MemoryChange[]>
>("homelab/model-factory/ReconciliationCommitUndo", {
  defaultValue: () => new Map(),
});

const undoMap = <K, V>(
  current: ReadonlyMap<K, V>,
  before: ReadonlyMap<K, V>,
  after: ReadonlyMap<K, V>
): ReadonlyMap<K, V> => {
  if (before === after) {
    return current;
  }
  const next = new Map(current);
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const previous = before.get(key);
    const written = after.get(key);
    if (previous === written || current.get(key) !== written) {
      continue;
    }
    if (previous === undefined) {
      next.delete(key);
    } else {
      next.set(key, previous);
    }
  }
  return next;
};

const undoChange =
  (
    before: InMemoryReconciliationState,
    after: InMemoryReconciliationState
  ): MemoryChange =>
  (current) => ({
    audit:
      before.audit === after.audit
        ? current.audit
        : current.audit.filter(
            (entry) =>
              !after.audit.includes(entry) || before.audit.includes(entry)
          ),
    auditCountsByRun: undoMap(
      current.auditCountsByRun,
      before.auditCountsByRun,
      after.auditCountsByRun
    ),
    corrections: undoMap(
      current.corrections,
      before.corrections,
      after.corrections
    ),
    cursors: undoMap(current.cursors, before.cursors, after.cursors),
    locks: undoMap(current.locks, before.locks, after.locks),
    runs: undoMap(current.runs, before.runs, after.runs),
  });

export const makeInMemoryReconciliationStateStore = Effect.gen(
  function* makeInMemoryReconciliationStateStore() {
    const ref = yield* Ref.make(initialMemoryState());
    const commitGate = yield* Semaphore.make(1);
    const checkLivePublicationTime = Effect.fnUntraced(
      function* checkInMemoryPublicationTime(timestamp: number) {
        const now = yield* Clock.currentTimeMillis;
        if (timestamp > now + FUTURE_PUBLICATION_TOLERANCE_MS) {
          return yield* futurePublication();
        }
      }
    );
    const serializePublication = <A, E>(effect: Effect.Effect<A, E>) =>
      Effect.gen(function* serialize() {
        const journals = yield* CommitUndo;
        return yield* journals.has(ref)
          ? effect
          : commitGate.withPermit(effect);
      });
    const modify = <A>(
      change: (
        state: InMemoryReconciliationState
      ) => [A, InMemoryReconciliationState]
    ) =>
      Effect.gen(function* modifyState() {
        const journals = yield* CommitUndo;
        return yield* Ref.modify(ref, (before) => {
          const [result, after] = change(before);
          if (before !== after) {
            journals.get(ref)?.push(undoChange(before, after));
          }
          return [result, after];
        });
      });
    const cursorMapKey = (taskId: TaskId, cursorKey: string) =>
      `${taskId}:${cursorKey}`;

    const service = ReconciliationStateStore.of({
      acquireLock: (lockKey, ownerRunId, now, ttlMs) =>
        commitGate.withPermit(
          modify((state) => {
            const existing = state.locks.get(lockKey);
            if (existing !== undefined && existing.expiresAt > now) {
              return [false, state];
            }
            const nextLocks = new Map(state.locks).set(lockKey, {
              acquiredAt: now,
              expiresAt: now + ttlMs,
              ownerRunId,
            });
            return [true, { ...state, locks: nextLocks }];
          })
        ),
      appendAudit: (input) =>
        Effect.gen(function* appendAudit() {
          const entry = yield* sanitizeAggregateAuditEntry(input);
          return yield* serializePublication(
            Effect.gen(function* appendCheckedAudit() {
              if (entry.mode === "live") {
                yield* checkLivePublicationTime(entry.at);
              }
              return yield* modify((state) => {
                if (state.audit.some(({ id }) => id === entry.id)) {
                  return [false, state];
                }
                return [true, { ...state, audit: [entry, ...state.audit] }];
              });
            })
          );
        }),
      checkLivePublicationTime,
      deleteByMessageId: (taskId, messageId) =>
        modify((state) => {
          const next = new Map(state.corrections);
          let correctionsDeleted = 0;
          for (const [id, entry] of state.corrections) {
            if (entry.taskId === taskId && entry.messageId === messageId) {
              next.delete(id);
              correctionsDeleted += 1;
            }
          }
          return [
            {
              correctionsDeleted,
              outcomesDeleted: 0,
              predictionsDeleted: 0,
            },
            { ...state, corrections: next },
          ];
        }),
      getCursor: (taskId, cursorKey) =>
        Ref.get(ref).pipe(
          Effect.map(
            ({ cursors }) =>
              cursors.get(cursorMapKey(taskId, cursorKey)) ?? null
          )
        ),
      hasAggregateRun: (sourceId, runId) =>
        Ref.get(ref).pipe(
          Effect.map(({ runs }) => runs.has(runMapKey(sourceId, runId)))
        ),
      listCorrections: (taskId, sourceId) =>
        Ref.get(ref).pipe(
          Effect.map(({ corrections }) =>
            [...corrections.values()]
              .filter(
                (entry) =>
                  entry.taskId === taskId && entry.sourceId === sourceId
              )
              .toSorted(
                (a, b) =>
                  a.correctedAt - b.correctedAt || a.id.localeCompare(b.id)
              )
          )
        ),
      markCorrectionsConsumed: (ids, runId, consumedAt) =>
        modify((state) => {
          const idSet = new Set(ids);
          const next = new Map(state.corrections);
          let updated = 0;
          for (const [id, entry] of state.corrections) {
            if (idSet.has(id) && entry.consumedAt === null) {
              next.set(id, {
                ...entry,
                consumedAt,
                consumedRunId: runId,
              });
              updated += 1;
            }
          }
          return [updated, { ...state, corrections: next }];
        }),
      pruneBefore: (taskId, beforeEpochMs) =>
        modify((state) => {
          const next = new Map(state.corrections);
          let correctionsDeleted = 0;
          for (const [id, entry] of state.corrections) {
            if (entry.taskId === taskId && entry.correctedAt < beforeEpochMs) {
              next.delete(id);
              correctionsDeleted += 1;
            }
          }
          return [
            {
              correctionsDeleted,
              outcomesDeleted: 0,
              predictionsDeleted: 0,
            },
            { ...state, corrections: next },
          ];
        }),
      publishAggregateRun: (run, audit) =>
        Effect.gen(function* publishInMemory() {
          const sanitized = yield* assertSanitizedAggregate(run);
          const entry =
            audit === undefined
              ? undefined
              : yield* sanitizeAggregateAuditEntry(audit);
          const compositeKey = runMapKey(sanitized.sourceId, sanitized.runId);
          return yield* serializePublication(
            Effect.gen(function* publishCheckedRun() {
              const timestamp = latestLivePublication(sanitized, entry);
              if (timestamp !== null) {
                yield* checkLivePublicationTime(timestamp);
              }
              return yield* modify((state) => {
                if (state.runs.has(compositeKey)) {
                  return [false, state];
                }
                const nextRuns = new Map(state.runs).set(
                  compositeKey,
                  sanitized
                );
                const nextAudit =
                  entry !== undefined &&
                  !state.audit.some(({ id }) => id === entry.id)
                    ? [entry, ...state.audit]
                    : state.audit;
                const auditCountsByRun = new Map(state.auditCountsByRun).set(
                  sanitized,
                  nextAudit.length
                );
                return [
                  true,
                  {
                    ...state,
                    audit: nextAudit,
                    auditCountsByRun,
                    runs: nextRuns,
                  },
                ];
              });
            })
          );
        }),
      recordCorrection: (correction) =>
        Effect.gen(function* recordInMemory() {
          const valid = yield* Schema.decodeUnknownEffect(
            OutcomeCorrectionSchema
          )(correction);
          return yield* modify((state) => {
            if (
              state.corrections.has(valid.id) ||
              [...state.corrections.values()].some(
                (entry) =>
                  entry.taskId === valid.taskId &&
                  entry.sourceId === valid.sourceId &&
                  entry.idempotencyKey === valid.idempotencyKey
              )
            ) {
              return [false, state];
            }
            const next = new Map(state.corrections).set(valid.id, valid);
            return [true, { ...state, corrections: next }];
          });
        }),
      releaseLock: (lockKey, ownerRunId) =>
        commitGate.withPermit(
          modify((state) => {
            const existing = state.locks.get(lockKey);
            if (existing?.ownerRunId !== ownerRunId) {
              return [undefined, state];
            }
            const nextLocks = new Map(state.locks);
            nextLocks.delete(lockKey);
            return [undefined, { ...state, locks: nextLocks }];
          })
        ),
      saveCursor: (
        cursor,
        { allowInputOffsetReset, expectedCursor, lockKey, lockOwner }
      ) =>
        Effect.gen(function* saveInMemory() {
          const valid = yield* Schema.decodeUnknownEffect(
            ReconciliationCursorSchema
          )(cursor);
          const now = yield* Clock.currentTimeMillis;
          const key = cursorMapKey(valid.taskId, valid.cursorKey);
          const saved = yield* modify((state) => {
            const lease = state.locks.get(lockKey);
            const current = state.cursors.get(key) ?? null;
            if (
              lease?.ownerRunId !== lockOwner ||
              lease.expiresAt <= now ||
              !sameCheckpoint(current, expectedCursor) ||
              !isMonotonic(current, valid, allowInputOffsetReset === true)
            ) {
              return [false, state];
            }
            const nextCursors = new Map(state.cursors).set(key, valid);
            return [true, { ...state, cursors: nextCursors }];
          });
          if (!saved) {
            return yield* checkpointRejected();
          }
        }),
      withCommitBoundary: (effect) =>
        commitGate.withPermit(
          Effect.gen(function* atomicInMemory() {
            const journals = yield* CommitUndo;
            const undo: MemoryChange[] = [];
            return yield* effect.pipe(
              Effect.provideService(
                CommitUndo,
                new Map(journals).set(ref, undo)
              ),
              Effect.onExit((exit) =>
                Exit.isFailure(exit)
                  ? Ref.update(ref, (state) => {
                      let restored = state;
                      for (const revert of undo.toReversed()) {
                        restored = revert(restored);
                      }
                      return restored;
                    })
                  : Effect.void
              )
            );
          })
        ),
    });

    return { ref, service };
  }
);

export const InMemoryReconciliationStateStore = Layer.effect(
  ReconciliationStateStore,
  makeInMemoryReconciliationStateStore.pipe(
    Effect.map(({ service }) => service)
  )
);
