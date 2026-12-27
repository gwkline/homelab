import type { Postgres } from "@homelab/pg/postgres";
import { Effect, Schema } from "effect";

import type { AggregateLineage } from "./training-aggregate.ts";
import type { TrainingServingAdapter } from "./training-serving.ts";

const Pending = Schema.Struct({
  from_id: Schema.String,
  from_version: Schema.NullOr(Schema.String),
  operation_id: Schema.String,
  to_version: Schema.NullOr(Schema.String),
});

export const pendingRelease = (sql: Postgres["Service"]["sql"]) =>
  sql`SELECT r.operation_id, r.from_id, previous.model_version AS from_version,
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

const decodeJournal = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ from_id: Schema.String }))
);

export const previousVerified = (
  sql: Postgres["Service"]["sql"],
  current: string
) =>
  sql`SELECT r.from_id FROM console_training_releases r
    JOIN model_artifacts_public a ON a.artifact_id = r.from_id
    WHERE r.result = 'applied' AND r.action = 'promote' AND r.to_id = ${current}
      AND a.task_id = 'email-classifier' AND a.stage = 'promote'
    ORDER BY r.at DESC, r.operation_id DESC LIMIT 1`.pipe(
    Effect.flatMap(decodeJournal),
    Effect.map((rows) => rows[0]?.from_id ?? null)
  );

const ServingArtifact = Schema.Struct({
  artifactId: Schema.String.check(Schema.isPattern(/^[\w][\w.-]{0,127}$/u)),
  createdAt: Schema.FiniteFromString,
  modelVersion: Schema.String,
});

export const verifiedServing = Effect.fnUntraced(function* (
  sql: Postgres["Service"]["sql"],
  current: AggregateLineage | null,
  actual: string | null
) {
  if (actual === null) {
    return null;
  }
  if (current?.modelVersion === actual) {
    return current;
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
