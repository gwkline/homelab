import { randomUUID } from "node:crypto";

import type { ReleaseChange, ReleaseResult } from "@homelab/api/training";
import {
  advanceRollout,
  validateLineage,
} from "@homelab/model-factory/promote";
import type { ArtifactRecord } from "@homelab/model-factory/promote";
import { makePostgresOutcomeStore } from "@homelab/model-factory/store";
import { taskSpecs } from "@homelab/model-factory/tasks";
import type { Postgres } from "@homelab/pg/postgres";
import { Clock, Context, Effect, Result } from "effect";

import { freshEvidence, readTrainingAggregate } from "./training-aggregate.ts";
import type { AggregateLineage, AggregateRun } from "./training-aggregate.ts";
import {
  journaledRollback,
  pendingRelease,
  recoverRelease,
  verifiedServing,
} from "./training-release-journal.ts";
import type { TrainingServingAdapter } from "./training-serving.ts";

const spec = taskSpecs["email-classifier"];
const lineageMatches = (
  record: ArtifactRecord,
  reference: AggregateLineage | null
) =>
  reference !== null &&
  record.artifactId === reference.artifactId &&
  record.createdAt === reference.createdAt &&
  record.datasetDigest === reference.datasetDigest &&
  record.gitSha === reference.gitSha &&
  record.modelVersion === reference.modelVersion &&
  record.parentArtifactId === reference.parentArtifactId &&
  record.registryNamespace === reference.registryNamespace &&
  record.specDigest === reference.specDigest &&
  record.stage === reference.stage &&
  record.stageStartedAt === reference.stageStartedAt;

const gatesPass = (
  evidence: AggregateRun["frozenGates"],
  rules: typeof spec.frozenGates | typeof spec.rollingGates,
  kind: "frozen" | "rolling"
) =>
  evidence.length === rules.length &&
  rules.every((rule) =>
    evidence.some(
      (entry) =>
        entry.kind === kind &&
        entry.metric === rule.metric &&
        entry.status === "passed" &&
        entry.minSamples === rule.minSamples &&
        entry.count >= rule.minSamples &&
        entry.minLowerBound === rule.minLowerBound &&
        entry.interval !== null &&
        entry.interval.count === entry.count &&
        entry.interval.lower >= rule.minLowerBound &&
        entry.interval.lower <= entry.interval.estimate &&
        entry.interval.estimate <= entry.interval.upper &&
        entry.interval.upper <= 1
    )
  );

// slop: evaluate all release blockers against the same snapshot.
export const promotionBlock = (run: AggregateRun): string | undefined => {
  const { shadowComparison: shadow, lineage } = run;
  if (!shadow || !lineage.candidate || !lineage.current) {
    return "No paired evaluation for the serving and candidate versions.";
  }
  if (lineage.candidate.stage !== "canary") {
    return "The candidate must complete canary before promotion.";
  }
  if (shadow.matchedEligibleCount < spec.rollout.canary.minSamples) {
    return "Not enough matched canary samples.";
  }
  if (!gatesPass(run.frozenGates, spec.frozenGates, "frozen")) {
    return "Frozen holdout gates have not passed.";
  }
  if (!gatesPass(run.rollingGates, spec.rollingGates, "rolling")) {
    return "Rolling outcome gates have not passed.";
  }
  if (
    !shadow.promotionEligible ||
    shadow.blockReasons.length > 0 ||
    !shadow.leakageChecked ||
    shadow.leakageDetected ||
    !shadow.pairedBaseline.passed ||
    shadow.pairedBaseline.lowerDelta === null ||
    shadow.pairedBaseline.count < spec.rollout.canary.minSamples ||
    shadow.pairedBaseline.minDelta !== spec.baselineComparison.minDelta ||
    shadow.pairedBaseline.lowerDelta < spec.baselineComparison.minDelta
  ) {
    return "The paired evaluation did not clear the release gates.";
  }
  return undefined;
};

const advance = (
  run: AggregateRun | null,
  moving: ArtifactRecord,
  parent: ArtifactRecord,
  now: number
) => {
  const incumbent = { artifact: parent };
  if (!run) {
    return advanceRollout(spec, moving, "rollback", {
      candidate: [],
      frozen: [],
      incumbent: { ...incumbent, samples: [] },
      now,
    });
  }
  const shadow = run.shadowComparison;
  return advanceRollout(spec, moving, "promote", {
    aggregate: {
      assessedAt: run.completedAt,
      baselinePassed: shadow?.pairedBaseline.passed === true,
      frozenPassed: gatesPass(run.frozenGates, spec.frozenGates, "frozen"),
      matchedEligibleCount: shadow?.matchedEligibleCount ?? 0,
      promotionEligible: shadow?.promotionEligible === true,
      rollingPassed: gatesPass(run.rollingGates, spec.rollingGates, "rolling"),
    },
    incumbent,
    now,
  });
};

// slop: execution, compensation and commit share one bounded release operation.
export const makeTrainingRelease = Effect.fnUntraced(function* (
  { sql, transaction }: Postgres["Service"],
  serving: TrainingServingAdapter["Service"]
) {
  const store = yield* makePostgresOutcomeStore;
  // slop: the callback owns the release lifecycle and transaction error recovery.
  return Effect.fnUntraced(function* (
    actor: string,
    change: ReleaseChange
  ): Effect.fn.Return<ReleaseResult> {
    if (!change.confirmation) {
      return "confirmation-required";
    }
    if (change.model !== spec.id) {
      return "not-eligible";
    }
    if (!serving.releaseConfigured) {
      return "serving-unavailable";
    }
    const operationId = randomUUID();
    const record = (result: ReleaseResult) =>
      sql`UPDATE console_training_releases SET result = ${result}
        WHERE operation_id = ${operationId}`.pipe(Effect.as(result));
    let restore: Effect.Effect<"rolled-back" | "health-failed"> | undefined;
    // oxlint-disable-next-line complexity -- Preserve transaction execution order. // slop: keep all fail-closed guards together.
    const execute = Effect.gen(function* (): Effect.fn.Return<
      ReleaseResult,
      unknown
    > {
      const locked = yield* sql<{
        locked: boolean;
      }>`SELECT pg_try_advisory_xact_lock(972, 1) AS locked`;
      if (locked[0]?.locked !== true) {
        return "conflict";
      }
      const pending = yield* pendingRelease(sql);
      if (pending) {
        return change.action === "rollback" &&
          change.runId === pending.from_id &&
          change.expectedServingRunId === pending.from_id
          ? yield* recoverRelease(sql, serving, pending)
          : "conflict";
      }
      const now = yield* Clock.currentTimeMillis;
      const run =
        change.action === "promote"
          ? freshEvidence(yield* readTrainingAggregate(sql, now))
          : null;
      if (change.action === "promote" && !run) {
        return "stale-evidence";
      }
      const currentRef = run?.lineage.current ?? null;
      const ready = yield* serving.readHealth;
      if (run && ready === null) {
        return "serving-unavailable";
      }
      const rollback = run ? null : yield* journaledRollback(sql, ready);
      const active = run
        ? yield* verifiedServing(sql, currentRef, ready)
        : rollback;
      if (
        !active ||
        active.artifactId !== change.expectedServingRunId ||
        (run &&
          (currentRef?.artifactId !== active.artifactId ||
            currentRef.modelVersion !== run.currentVersion))
      ) {
        return "conflict";
      }
      const targetRef = run?.lineage.candidate ?? null;
      if (
        run
          ? targetRef?.artifactId !== change.runId ||
            promotionBlock(run) !== undefined
          : change.runId !== rollback?.previousRunId
      ) {
        return "not-eligible";
      }
      yield* sql`SELECT id FROM model_artifacts
        WHERE id IN (${active.artifactId}, ${change.runId}) AND task_id = 'email-classifier'
        ORDER BY id FOR UPDATE`;
      const current = yield* store.getArtifact(active.artifactId);
      const target = yield* store.getArtifact(change.runId);
      if (
        !current ||
        !target ||
        current.stage !== "promote" ||
        current.modelVersion !== active.modelVersion ||
        (current.artifactId === currentRef?.artifactId &&
          !lineageMatches(current, currentRef))
      ) {
        return "conflict";
      }
      const [moving, parent] = run ? [target, current] : [current, target];
      if (
        target.taskId !== spec.id ||
        parent.stage !== "promote" ||
        !validateLineage(spec, moving, parent) ||
        (run &&
          (!lineageMatches(target, targetRef) ||
            run.candidateVersion !== target.modelVersion ||
            run.shadowComparison?.current.artifactId !== current.artifactId ||
            run.shadowComparison.candidate.artifactId !== target.artifactId ||
            run.shadowComparison.window.through !== run.completedAt))
      ) {
        return "not-eligible";
      }
      const advanced = advance(run, moving, parent, now);
      if (Result.isFailure(advanced)) {
        return "not-eligible";
      }
      // Commit the intent on another pooled connection while the release lock stays held.
      yield* sql`INSERT INTO console_training_releases
        (operation_id, actor, at, action, from_id, to_id, result)
        VALUES (${operationId}, ${actor}, ${now}, ${change.action}, ${current.artifactId}, ${target.artifactId}, 'requested')`.pipe(
        Effect.updateContext((context: Context.Context<never>) =>
          Context.omit(sql.transactionService)(context)
        )
      );
      restore = Effect.gen(function* () {
        const reset = yield* serving.switchModel(
          target.modelVersion,
          current.modelVersion,
          `${operationId}-rollback`
        );
        return reset === "switched" &&
          (yield* serving.readHealth) === current.modelVersion
          ? ("rolled-back" as const)
          : ("health-failed" as const);
      });
      const switched = yield* serving.switchModel(
        current.modelVersion,
        target.modelVersion,
        operationId
      );
      if (switched === "conflict") {
        restore = undefined;
        return yield* record("conflict");
      }
      if (
        switched !== "switched" ||
        (yield* serving.readHealth) !== target.modelVersion
      ) {
        const result = yield* restore;
        restore = undefined;
        return yield* record(result);
      }
      if (!(yield* store.saveTransition(moving, advanced.success))) {
        const result = yield* restore;
        restore = undefined;
        return yield* record(result === "health-failed" ? result : "conflict");
      }
      return yield* record("applied");
    });
    return yield* transaction(execute).pipe(
      Effect.catch(() =>
        restore
          ? restore.pipe(
              Effect.tap((result) => record(result).pipe(Effect.ignore))
            )
          : Effect.succeed("serving-unavailable" as const)
      )
    );
  });
});
