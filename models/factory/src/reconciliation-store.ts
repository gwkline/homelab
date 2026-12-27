// oxlint-disable max-classes-per-file -- ReconciliationStateStore and its typed error belong to one store module.
import type { PostgresError } from "@homelab/pg/errors";
import { Postgres } from "@homelab/pg/postgres";
import { Context, Effect, Layer, Ref, Schema } from "effect";
import type { SqlError } from "effect/sql/SqlError";

import {
  assertSanitizedAggregate,
  EmailAggregateRunRecordSchema,
} from "./aggregate-contract.ts";
import type {
  AggregateAuditEntry,
  AggregateSanitizationError,
  EmailAggregateRunRecord,
} from "./aggregate-contract.ts";
import { TriageLabelSchema } from "./records.ts";
import { EpochMs, NonEmpty, TaskIdSchema } from "./specs.ts";
import type { TaskId } from "./specs.ts";

export const ReconciliationCursorSchema = Schema.Struct({
  cursorKey: NonEmpty,
  gmailHistoryId: Schema.NullOr(NonEmpty),
  inputLineOffset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  lastPredictedAt: EpochMs,
  lastPredictionId: Schema.String,
  lastRunId: NonEmpty,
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
  taskId: TaskIdSchema,
});
export type OutcomeCorrection = typeof OutcomeCorrectionSchema.Type;

export interface RetentionResult {
  readonly correctionsDeleted: number;
  readonly outcomesDeleted: number;
  readonly predictionsDeleted: number;
}

export type ReconciliationStoreError =
  | SqlError
  | PostgresError
  | Schema.SchemaError
  | AggregateSanitizationError;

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
  readonly deleteByMessageId: (
    taskId: TaskId,
    messageId: string
  ) => Effect.Effect<RetentionResult, ReconciliationStoreError>;
  readonly getCursor: (
    taskId: TaskId,
    cursorKey: string
  ) => Effect.Effect<ReconciliationCursor | null, ReconciliationStoreError>;
  readonly listCorrections: (
    taskId: TaskId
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
    run: EmailAggregateRunRecord
  ) => Effect.Effect<boolean, ReconciliationStoreError>;
  readonly recordCorrection: (
    correction: OutcomeCorrection
  ) => Effect.Effect<boolean, ReconciliationStoreError>;
  readonly releaseLock: (
    lockKey: string,
    ownerRunId: string
  ) => Effect.Effect<void, ReconciliationStoreError>;
  readonly saveCursor: (
    cursor: ReconciliationCursor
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
      gmail_history_id: Schema.NullOr(NonEmpty),
      input_line_offset: Schema.FiniteFromString.pipe(
        Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
      ),
      last_predicted_at: Schema.FiniteFromString.pipe(Schema.decodeTo(EpochMs)),
      last_prediction_id: Schema.String,
      last_run_id: NonEmpty,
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
      task_id: TaskIdSchema,
    })
  )
);

export const makePostgresReconciliationStateStore = Effect.gen(
  function* makePostgresReconciliationStateStore() {
    const { sql, transaction } = yield* Postgres;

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
      appendAudit: (entry) =>
        sql`INSERT INTO model_reconciliation_audit (id, run_id, task_id, source_id, source_scope, at, mode, status, summary, actor)
        VALUES (${entry.id}, ${entry.runId}, ${entry.taskId}, ${entry.sourceId}, ${entry.sourceScope}, ${entry.at}, ${entry.mode}, ${entry.status}, ${entry.summary}, ${entry.actor})
        ON CONFLICT (id) DO NOTHING RETURNING id`.pipe(
          Effect.map((rows) => rows.length === 1)
        ),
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
            input_line_offset::text AS input_line_offset, last_run_id,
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
              lastPredictedAt: row.last_predicted_at,
              lastPredictionId: row.last_prediction_id,
              lastRunId: row.last_run_id,
              taskId: row.task_id,
              updatedAt: row.updated_at,
            } satisfies ReconciliationCursor;
          })
        ),
      listCorrections: (taskId) =>
        sql`SELECT id, idempotency_key, task_id, message_id, prediction_id,
            correct_label, actor, source, reason,
            corrected_at::text AS corrected_at,
            consumed_at::text AS consumed_at, consumed_run_id
        FROM model_outcome_corrections
        WHERE task_id = ${taskId}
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
      publishAggregateRun: (run) =>
        Effect.gen(function* publishRun() {
          const sanitized = yield* assertSanitizedAggregate(run);
          const data = yield* encodeRun(sanitized);
          const rows = yield* sql`
            INSERT INTO model_reconciliation_runs (run_id, task_id, source_id, source_scope, completed_at, mode, data)
            VALUES (${sanitized.runId}, ${sanitized.taskId}, ${sanitized.sourceId}, ${sanitized.sourceScope}, ${sanitized.completedAt}, ${sanitized.mode}, ${data}::jsonb)
            ON CONFLICT (source_id, run_id) DO NOTHING RETURNING run_id`;
          return rows.length === 1;
        }),
      recordCorrection: (correction) =>
        Effect.gen(function* insertCorrection() {
          const valid = yield* Schema.decodeUnknownEffect(
            OutcomeCorrectionSchema
          )(correction);
          const rows = yield* sql`
            INSERT INTO model_outcome_corrections
              (id, idempotency_key, task_id, message_id, prediction_id, correct_label, actor, source, reason, corrected_at, consumed_at, consumed_run_id)
            VALUES
              (${valid.id}, ${valid.idempotencyKey}, ${valid.taskId}, ${valid.messageId}, ${valid.predictionId}, ${valid.correctLabel}, ${valid.actor}, ${valid.source}, ${valid.reason}, ${valid.correctedAt}, ${valid.consumedAt}, ${valid.consumedRunId})
            ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`;
          return rows.length === 1;
        }),
      releaseLock: (lockKey, ownerRunId) =>
        sql`DELETE FROM model_reconciliation_locks
        WHERE lock_key = ${lockKey} AND owner_run_id = ${ownerRunId}`.pipe(
          Effect.asVoid
        ),
      saveCursor: (cursor) =>
        Effect.gen(function* upsertCursor() {
          const valid = yield* Schema.decodeUnknownEffect(
            ReconciliationCursorSchema
          )(cursor);
          yield* sql`
            INSERT INTO model_reconciliation_cursors
              (task_id, cursor_key, last_predicted_at, last_prediction_id, gmail_history_id, input_line_offset, last_run_id, updated_at)
            VALUES
              (${valid.taskId}, ${valid.cursorKey}, ${valid.lastPredictedAt}, ${valid.lastPredictionId}, ${valid.gmailHistoryId}, ${valid.inputLineOffset}, ${valid.lastRunId}, ${valid.updatedAt})
            ON CONFLICT (task_id, cursor_key) DO UPDATE
            SET last_predicted_at = EXCLUDED.last_predicted_at,
                last_prediction_id = EXCLUDED.last_prediction_id,
                gmail_history_id = EXCLUDED.gmail_history_id,
                input_line_offset = EXCLUDED.input_line_offset,
                last_run_id = EXCLUDED.last_run_id,
                updated_at = EXCLUDED.updated_at`;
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
  readonly corrections: ReadonlyMap<string, OutcomeCorrection>;
  readonly cursors: ReadonlyMap<string, ReconciliationCursor>;
  readonly locks: ReadonlyMap<string, LockEntry>;
  readonly runs: ReadonlyMap<string, EmailAggregateRunRecord>;
}

const initialMemoryState = (): InMemoryReconciliationState => ({
  audit: [],
  corrections: new Map(),
  cursors: new Map(),
  locks: new Map(),
  runs: new Map(),
});

export const makeInMemoryReconciliationStateStore = Effect.gen(
  function* makeInMemoryReconciliationStateStore() {
    const ref = yield* Ref.make(initialMemoryState());
    const cursorMapKey = (taskId: TaskId, cursorKey: string) =>
      `${taskId}:${cursorKey}`;

    const service = ReconciliationStateStore.of({
      acquireLock: (lockKey, ownerRunId, now, ttlMs) =>
        Ref.modify(ref, (state) => {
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
        }),
      appendAudit: (entry) =>
        Ref.modify(ref, (state) => {
          if (state.audit.some(({ id }) => id === entry.id)) {
            return [false, state];
          }
          return [true, { ...state, audit: [entry, ...state.audit] }];
        }),
      deleteByMessageId: (taskId, messageId) =>
        Ref.modify(ref, (state) => {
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
      listCorrections: (taskId) =>
        Ref.get(ref).pipe(
          Effect.map(({ corrections }) =>
            [...corrections.values()]
              .filter((entry) => entry.taskId === taskId)
              .toSorted(
                (a, b) =>
                  a.correctedAt - b.correctedAt || a.id.localeCompare(b.id)
              )
          )
        ),
      markCorrectionsConsumed: (ids, runId, consumedAt) =>
        Ref.modify(ref, (state) => {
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
        Ref.modify(ref, (state) => {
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
      publishAggregateRun: (run) =>
        Effect.gen(function* publishInMemory() {
          const sanitized = yield* assertSanitizedAggregate(run);
          const compositeKey = `${sanitized.sourceId}:${sanitized.runId}`;
          return yield* Ref.modify(ref, (state) => {
            if (state.runs.has(compositeKey)) {
              return [false, state];
            }
            const nextRuns = new Map(state.runs).set(compositeKey, sanitized);
            return [true, { ...state, runs: nextRuns }];
          });
        }),
      recordCorrection: (correction) =>
        Effect.gen(function* recordInMemory() {
          const valid = yield* Schema.decodeUnknownEffect(
            OutcomeCorrectionSchema
          )(correction);
          return yield* Ref.modify(ref, (state) => {
            if (
              [...state.corrections.values()].some(
                (entry) => entry.idempotencyKey === valid.idempotencyKey
              )
            ) {
              return [false, state];
            }
            const next = new Map(state.corrections).set(valid.id, valid);
            return [true, { ...state, corrections: next }];
          });
        }),
      releaseLock: (lockKey, ownerRunId) =>
        Ref.update(ref, (state) => {
          const existing = state.locks.get(lockKey);
          if (existing?.ownerRunId !== ownerRunId) {
            return state;
          }
          const nextLocks = new Map(state.locks);
          nextLocks.delete(lockKey);
          return { ...state, locks: nextLocks };
        }),
      saveCursor: (cursor) =>
        Effect.gen(function* saveInMemory() {
          const valid = yield* Schema.decodeUnknownEffect(
            ReconciliationCursorSchema
          )(cursor);
          yield* Ref.update(ref, (state) => {
            const nextCursors = new Map(state.cursors).set(
              cursorMapKey(valid.taskId, valid.cursorKey),
              valid
            );
            return { ...state, cursors: nextCursors };
          });
        }),
      // In-memory commit boundary: snapshots state before running the effect
      // and rolls back on failure so cursor/run state never advances on partial failure.
      withCommitBoundary: (effect) =>
        Effect.gen(function* atomicInMemory() {
          const snapshot = yield* Ref.get(ref);
          const result = yield* Effect.result(effect);
          if (result._tag === "Failure") {
            yield* Ref.set(ref, snapshot);
            return yield* Effect.fail(result.failure);
          }
          return result.success;
        }),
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
