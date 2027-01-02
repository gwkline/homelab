import type { ReleaseChange } from "@homelab/api/training";
import { Postgres } from "@homelab/pg/postgres";
import { Effect, Schema } from "effect";

import { readTrainingAggregate } from "../../server/src/training-aggregate.ts";

export const auditFailure = (sourceId: string, at: number) =>
  Effect.flatMap(
    Postgres,
    ({ sql }) =>
      sql`INSERT INTO model_reconciliation_audit
      (id, run_id, task_id, source_id, source_scope, at, mode, status, summary, actor)
      VALUES (${sourceId}, 'test-run', 'email-classifier', ${sourceId},
        'dedicated-personal', ${at}, 'live', 'failed', 'synthetic', 'synthetic')`
  );

export const clearAudit = (sourceId: string) =>
  Effect.flatMap(
    Postgres,
    ({ sql }) =>
      sql`DELETE FROM model_reconciliation_audit WHERE source_id = ${sourceId}`
  );

export const otherSourceSnapshot = (now: number) =>
  Effect.flatMap(Postgres, ({ sql }) =>
    readTrainingAggregate(sql, now, "other-personal")
  );

export const rollbackRelease = {
  releases: [{ previousRunId: "current", servingRunId: "candidate" }],
};

export const browserPromotionId = "00000000-0000-4000-8000-000000000001";

export const requestBrowserPromotion = Effect.flatMap(
  Postgres,
  ({ sql }) =>
    sql`INSERT INTO console_training_releases
      (operation_id, actor, at, action, from_id, to_id, result)
      VALUES (${browserPromotionId}, 'synthetic', 0, 'promote', 'current', 'candidate', 'requested')`
);

export const browserPromotionResult = Effect.flatMap(Postgres, ({ sql }) =>
  sql<{ result: string }>`SELECT result FROM console_training_releases
      WHERE operation_id = ${browserPromotionId}`.pipe(
    Effect.map((rows) => rows[0]?.result)
  )
);

export const clearBrowserPromotion = Effect.flatMap(
  Postgres,
  ({ sql }) =>
    sql`DELETE FROM console_training_releases WHERE operation_id = ${browserPromotionId}`
);

export const grantReconciliationRead = Effect.gen(function* () {
  const { sql } = yield* Postgres;
  yield* sql`GRANT SELECT ON model_reconciliation_runs, model_reconciliation_audit,
    console_training_releases TO training_test_denied`;
  yield* sql`REVOKE SELECT ON model_artifacts_public FROM training_test_denied`;
});

export const setReleaseJournalVisible = (visible: boolean) =>
  Effect.flatMap(Postgres, ({ sql }) =>
    visible
      ? sql`ALTER TABLE hidden_training_releases RENAME TO console_training_releases`
      : sql`ALTER TABLE console_training_releases RENAME TO hidden_training_releases`
  );

export const setArtifactViewVisible = (visible: boolean) =>
  Effect.flatMap(Postgres, ({ sql }) =>
    visible
      ? sql`ALTER VIEW hidden_training_artifacts RENAME TO model_artifacts_public`
      : sql`ALTER VIEW model_artifacts_public RENAME TO hidden_training_artifacts`
  );

export const withMissingArtifactView = <A>(run: () => Promise<A>) =>
  Effect.acquireUseRelease(
    setArtifactViewVisible(false),
    () => Effect.promise(run),
    () => Effect.orDie(setArtifactViewVisible(true))
  );

export const failAppliedCommit = Effect.flatMap(Postgres, ({ sql }) =>
  Effect.all([
    sql`CREATE FUNCTION fail_applied_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic commit failure'; END $$`,
    sql`CREATE CONSTRAINT TRIGGER fail_applied_commit AFTER UPDATE ON console_training_releases
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.result = 'applied')
      EXECUTE FUNCTION fail_applied_commit()`,
  ])
);

export const restoreAppliedCommit = Effect.flatMap(Postgres, ({ sql }) =>
  Effect.all([
    sql`DROP TRIGGER fail_applied_commit ON console_training_releases`,
    sql`DROP FUNCTION fail_applied_commit()`,
  ])
);

export const requestedReleases = Effect.flatMap(
  Postgres,
  ({ sql }) =>
    sql`SELECT actor, from_id, to_id FROM console_training_releases WHERE result = 'requested'`
);

export const pendingPromotion = {
  actor: "synthetic-operator",
  from_id: "current",
  to_id: "candidate",
};

export const pendingReleaseNotice = {
  releaseBlockedReason: "A release request is awaiting a verified outcome.",
};

export const candidateStage = Effect.flatMap(
  Postgres,
  ({ sql }) =>
    sql`SELECT data->>'stage' AS stage FROM model_artifacts WHERE id = 'candidate'`
);

export const failRollbackJournal = Effect.flatMap(Postgres, ({ sql }) =>
  Effect.all([
    sql`CREATE FUNCTION fail_rollback_journal() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic journal failure'; END $$`,
    sql`CREATE TRIGGER fail_rollback_journal BEFORE UPDATE ON console_training_releases
      FOR EACH ROW WHEN (NEW.result = 'rolled-back') EXECUTE FUNCTION fail_rollback_journal()`,
  ])
);

export const restoreRollbackJournal = Effect.flatMap(Postgres, ({ sql }) =>
  Effect.all([
    sql`DROP TRIGGER fail_rollback_journal ON console_training_releases`,
    sql`DROP FUNCTION fail_rollback_journal()`,
  ])
);

export const promote: ReleaseChange = {
  action: "promote",
  confirmation: true,
  expectedServingRunId: "current",
  model: "email-classifier",
  runId: "candidate",
};

export const rollback: ReleaseChange = {
  ...promote,
  action: "rollback",
  expectedServingRunId: "candidate",
  runId: "current",
};

export const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

// slop: decode the synthetic switch request synchronously at the HTTP fixture boundary.
export const decodeSwitch = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      expectedVersion: Schema.String,
      targetVersion: Schema.String,
    })
  )
);

export const testOutcomes = {
  denominators: {
    actualResponds: 65,
    autoArchivedProxies: 10,
    confirmedOutcomes: 65,
    eligiblePredictions: 70,
    scoredRespondPredictions: 65,
  },
  falseArchives: 1,
  inboxReductionCount: 9,
  inboxReductionDenominator: 70,
  inboxReductionRate: 9 / 70,
  inboxRestorations: 1,
  missedReplies: 2,
};
