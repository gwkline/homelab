import type { ReleaseChange } from "@homelab/api/training";
import { Postgres } from "@homelab/pg/postgres";
import { Effect, Schema } from "effect";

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
