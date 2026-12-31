import type { Postgres } from "@homelab/pg/postgres";
import { Effect, Schema } from "effect";

import type { AggregateLineage } from "./training-aggregate.ts";
import type { TrainingServingAdapter } from "./training-serving.ts";

const Pending = Schema.Struct({
  from_created_at: Schema.NullOr(Schema.FiniteFromString),
  from_id: Schema.String,
  from_version: Schema.NullOr(Schema.String),
  operation_id: Schema.String,
  to_version: Schema.NullOr(Schema.String),
});

export const pendingRelease = (sql: Postgres["Service"]["sql"]) =>
  sql`SELECT r.operation_id, r.from_id, previous.model_version AS from_version,
      previous.created_at::text AS from_created_at,
      target.model_version AS to_version
    FROM console_training_releases r
    LEFT JOIN model_artifacts_public previous
      ON previous.artifact_id = r.from_id AND previous.task_id = 'email-classifier'
    LEFT JOIN model_artifacts_public target
      ON target.artifact_id = r.to_id AND target.task_id = 'email-classifier'
    WHERE r.result = 'requested' ORDER BY r.at, r.operation_id LIMIT 1`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Pending))),
    Effect.map((rows) => rows[0] ?? null)
  );

export const canRecoverRelease = (
  pending: typeof Pending.Type,
  actual: string | null
) =>
  actual !== null &&
  actual === pending.from_version &&
  pending.to_version !== null;

export const recoverableServing = (
  pending: typeof Pending.Type | null,
  actual: string | null
) => {
  if (
    pending === null ||
    pending.from_created_at === null ||
    pending.from_version === null ||
    !canRecoverRelease(pending, actual)
  ) {
    return null;
  }
  return {
    artifactId: pending.from_id,
    createdAt: pending.from_created_at,
    modelVersion: pending.from_version,
  };
};

export const recoverRelease = Effect.fnUntraced(function* (
  sql: Postgres["Service"]["sql"],
  serving: TrainingServingAdapter["Service"],
  pending: typeof Pending.Type
) {
  const actual = pending.from_version;
  if (
    actual === null ||
    pending.to_version === null ||
    (yield* serving.readHealth) !== actual
  ) {
    return "conflict" as const;
  }
  // Replaying the compensation also fences an original switch still in flight.
  const reset = yield* serving.switchModel(
    pending.to_version,
    actual,
    `${pending.operation_id}-rollback`
  );
  if (reset !== "switched" || (yield* serving.readHealth) !== actual) {
    return "health-failed" as const;
  }
  yield* sql`UPDATE console_training_releases SET result = 'rolled-back'
    WHERE operation_id = ${pending.operation_id} AND result = 'requested'`;
  return "rolled-back" as const;
});

const ServingArtifact = Schema.Struct({
  artifactId: Schema.String.check(Schema.isPattern(/^[\w][\w.-]{0,127}$/u)),
  createdAt: Schema.FiniteFromString,
  modelVersion: Schema.String,
});

const RollbackArtifact = Schema.Struct({
  ...ServingArtifact.fields,
  previousRunId: ServingArtifact.fields.artifactId,
});

export const journaledRollback = (
  sql: Postgres["Service"]["sql"],
  actual: string | null
) =>
  sql`SELECT active.artifact_id AS "artifactId", active.created_at::text AS "createdAt",
      active.model_version AS "modelVersion", previous.artifact_id AS "previousRunId"
    FROM (SELECT action, from_id, to_id FROM console_training_releases
          WHERE result = 'applied' ORDER BY at DESC, operation_id DESC LIMIT 1) latest
    JOIN model_artifacts_public active ON active.artifact_id = latest.to_id
    JOIN model_artifacts_public previous ON previous.artifact_id = latest.from_id
    WHERE latest.action = 'promote'
      AND active.task_id = 'email-classifier' AND active.stage = 'promote'
      AND previous.task_id = 'email-classifier' AND previous.stage = 'promote'
      AND (${actual}::text IS NULL OR active.model_version = ${actual}::text)`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(RollbackArtifact))),
    Effect.map((rows) => rows[0] ?? null)
  );

export const verifiedServing = Effect.fnUntraced(function* (
  sql: Postgres["Service"]["sql"],
  current: AggregateLineage | null,
  actual: string | null,
  allowMissingJournal = false
) {
  if (actual === null) {
    return null;
  }
  if (current?.modelVersion === actual) {
    return current;
  }
  if (allowMissingJournal) {
    const [journal] = yield* sql<{
      exists: boolean;
    }>`SELECT to_regclass('console_training_releases') IS NOT NULL AS exists`;
    if (journal?.exists !== true) {
      return null;
    }
  }
  const rows = yield* sql`SELECT a.artifact_id AS "artifactId",
      a.created_at::text AS "createdAt", a.model_version AS "modelVersion"
    FROM (SELECT to_id FROM console_training_releases
          WHERE result = 'applied' ORDER BY at DESC, operation_id DESC LIMIT 1) latest
    JOIN model_artifacts_public a ON a.artifact_id = latest.to_id
    WHERE a.task_id = 'email-classifier' AND a.stage = 'promote'
      AND a.model_version = ${actual}`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(ServingArtifact)))
  );
  return rows[0] ?? null;
});
