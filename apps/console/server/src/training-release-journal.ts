import type { Postgres } from "@homelab/pg/postgres";
import { Effect, Schema } from "effect";

import type { AggregateLineage } from "./training-aggregate.ts";

export const pendingRelease = (sql: Postgres["Service"]["sql"]) =>
  sql`SELECT operation_id FROM console_training_releases
      WHERE result = 'requested' LIMIT 1`.pipe(
    Effect.map((rows) => rows.length > 0)
  );

const JournalRow = Schema.Struct({ from_id: Schema.String });
const decodeJournal = Schema.decodeUnknownEffect(Schema.Array(JournalRow));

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
