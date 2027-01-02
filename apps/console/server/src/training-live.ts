import type { TrainingData, TrainingRun } from "@homelab/api/training";
import { DEFAULT_PG_CONFIG } from "@homelab/pg/config";
import { fromSqlError } from "@homelab/pg/errors";
import { layer } from "@homelab/pg/live";
import { Postgres } from "@homelab/pg/postgres";
import { Clock, Config, Effect, Layer, Option, Redacted } from "effect";
import { isSqlError } from "effect/sql/SqlError";

import {
  readTrainingAggregate,
  reconciliationBlock,
} from "./training-aggregate.ts";
import type { AggregateLineage } from "./training-aggregate.ts";
import {
  canRecoverRelease,
  journaledRollback,
  pendingRelease,
  recoverableServing,
  verifiedServing,
} from "./training-release-journal.ts";
import { makeTrainingRelease, promotionBlock } from "./training-release.ts";
import { servingAdapter } from "./training-serving.ts";
import type { TrainingServingAdapter } from "./training-serving.ts";
import {
  TrainingSource,
  TrainingSourceUnconfigured,
} from "./training-source.ts";

const toRun = (
  lineage: Pick<AggregateLineage, "artifactId" | "createdAt" | "modelVersion">,
  gate: TrainingRun["gate"]
): TrainingRun => ({
  dataset: "Email outcomes",
  gate,
  id: lineage.artifactId,
  loss: [],
  lossAvailable: false,
  metrics: [],
  model: "email-classifier",
  startedAt: new Date(lineage.createdAt).toISOString(),
  state: "completed",
  version: lineage.modelVersion,
});

const readReconciliation = (sql: Postgres["Service"]["sql"], now: number) =>
  readTrainingAggregate(sql, now).pipe(
    Effect.map(({ audit, freshness, publication, run }) => ({
      blocked: reconciliationBlock(audit, run, publication),
      freshness,
      run,
    })),
    // oxlint-disable-next-line promise/prefer-await-to-then -- Effect error recovery.
    Effect.catch((error) =>
      isSqlError(error)
        ? Effect.fail(error)
        : Effect.succeed({
            blocked: "failed" as const,
            freshness: undefined,
            run: null,
          })
    )
  );

// slop: the layer builds both the read snapshot and independently guarded releases.
const trainingLive = (serving?: TrainingServingAdapter["Service"]) =>
  Layer.effect(
    TrainingSource,
    // slop: complete snapshot and database error classification share one service.
    Effect.gen(function* () {
      const postgres = yield* Postgres;
      const { sql } = postgres;
      // oxlint-disable-next-line complexity -- Exhaustive snapshot and readiness classification. // slop: classify both together.
      const read = Effect.gen(function* (): Effect.fn.Return<
        TrainingData,
        unknown
      > {
        const now = yield* Clock.currentTimeMillis;
        const { blocked, freshness, run } = yield* readReconciliation(sql, now);
        const candidate = run?.lineage.candidate ?? null;
        const current = run?.lineage.current ?? null;
        const actual = serving ? yield* serving.readHealth : null;
        const pending = serving?.releaseConfigured
          ? yield* pendingRelease(sql)
          : null;
        const rollback =
          serving?.releaseConfigured && !pending
            ? yield* journaledRollback(sql, actual)
            : null;
        const active =
          rollback ??
          (yield* verifiedServing(
            sql,
            current,
            actual,
            !serving?.releaseConfigured
          ).pipe(
            // oxlint-disable-next-line promise/prefer-await-to-then -- Effect error recovery.
            Effect.catch((error) =>
              isSqlError(error) ? Effect.fail(error) : Effect.succeed(null)
            )
          )) ??
          recoverableServing(pending, actual);
        const servingId = active?.artifactId ?? null;
        const recoverable =
          pending !== null &&
          pending.from_id === servingId &&
          canRecoverRelease(pending, actual);
        if (!active && !recoverable && (blocked || !run)) {
          return {
            _tag: blocked ?? "empty",
            ...(freshness === undefined ? {} : { freshness }),
          };
        }
        const previous = recoverable
          ? servingId
          : (rollback?.previousRunId ?? null);
        let promoteReason = run
          ? promotionBlock(run)
          : "No completed reconciliation evidence is available.";
        if (recoverable) {
          promoteReason = "Resolve the pending release before promoting.";
        } else if (blocked) {
          promoteReason =
            blocked === "failed"
              ? "Email reconciliation did not complete successfully."
              : "Waiting for email reconciliation to finish.";
        } else if (freshness?.status === "stale") {
          promoteReason = "Reconciliation evidence is stale.";
        } else if (!actual) {
          promoteReason =
            "The classifier did not report a healthy serving version.";
        } else if (servingId && servingId !== current?.artifactId) {
          promoteReason =
            "Waiting for reconciliation of the current serving version.";
        }
        let releaseBlockedReason: string | undefined;
        if (!serving?.releaseConfigured) {
          releaseBlockedReason = "Release controller is not configured.";
        } else if (pending && !recoverable) {
          releaseBlockedReason =
            "A release request is awaiting a verified outcome.";
        } else if (!actual && !rollback) {
          releaseBlockedReason =
            "The classifier did not report a healthy serving version.";
        } else if (!servingId) {
          releaseBlockedReason =
            "The serving version does not match the latest reconciliation.";
        }
        return {
          _tag: "available",
          history: [],
          ...(releaseBlockedReason === undefined
            ? {}
            : { releaseBlockedReason }),
          ...(promoteReason === undefined
            ? {}
            : { promotionBlockedReason: promoteReason }),
          queue: [],
          releases:
            servingId === null
              ? []
              : [
                  {
                    model: "email-classifier",
                    previousRunId: previous,
                    servingRunId: servingId,
                    servingVerified: actual !== null,
                  },
                ],
          runs: [
            ...(current ? [toRun(current, "passed")] : []),
            ...(candidate
              ? [
                  toRun(
                    candidate,
                    promoteReason === undefined ? "passed" : "failed"
                  ),
                ]
              : []),
            ...(active &&
            active.artifactId !== current?.artifactId &&
            active.artifactId !== candidate?.artifactId
              ? [toRun(active, "passed")]
              : []),
          ],
          samples: [],
          ...(run && freshness
            ? {
                snapshot: {
                  coverage: run.coverage,
                  freshness,
                  gateEvidence: {
                    frozen: run.frozenGates,
                    rolling: run.rollingGates,
                  },
                  lineage: run.lineage,
                  manualCorrectionsConsumed: run.manualCorrectionsConsumed,
                  outcomes: run.outcomes,
                  sampleCount: run.coverage.eligiblePredictions,
                  shadowComparison: run.shadowComparison,
                },
              }
            : {}),
        };
      }).pipe(
        // oxlint-disable-next-line promise/prefer-await-to-then -- Effect error recovery.
        Effect.catch((error): Effect.Effect<TrainingData> => {
          if (!isSqlError(error)) {
            return Effect.succeed({ _tag: "failed" });
          }
          const { sqlState } = fromSqlError(error);
          return Effect.succeed({
            _tag:
              sqlState === "42501" || sqlState?.startsWith("28")
                ? "permission-denied"
                : "unreachable",
          });
        })
      );
      const change = serving
        ? yield* makeTrainingRelease(postgres, serving)
        : () => Effect.succeed("serving-unavailable" as const);
      return TrainingSource.of({ change, read });
    })
  );

const httpUrl = (value: string, path?: string) => {
  if (!URL.canParse(value)) {
    return;
  }
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  ) {
    return;
  }
  return path === undefined ? url : new URL(path, url);
};

const unreachable = Layer.succeed(TrainingSource, {
  change: () => Effect.succeed("serving-unavailable"),
  read: Effect.succeed<TrainingData>({ _tag: "unreachable" }),
});

export const TrainingSourceLive = Layer.unwrap(
  Effect.gen(function* () {
    const enabled = yield* Config.Boolean("CONSOLE_TRAINING_ENABLED").pipe(
      Config.withDefault(false)
    );
    if (!enabled) {
      return TrainingSourceUnconfigured;
    }
    const db = yield* Config.option(
      Config.Redacted("CONSOLE_TRAINING_DATABASE_URL")
    );
    if (Option.isNone(db) || !Redacted.value(db.value)) {
      return TrainingSourceUnconfigured;
    }
    const health = yield* Config.String("CONSOLE_TRAINING_HEALTH_URL").pipe(
      Config.withDefault("")
    );
    const email = yield* Config.String("CONSOLE_MODELS_EMAIL_URL").pipe(
      Config.withDefault("")
    );
    const controller = yield* Config.String(
      "CONSOLE_TRAINING_RELEASE_URL"
    ).pipe(Config.withDefault(""));
    const token = yield* Config.option(
      Config.Redacted("CONSOLE_TRAINING_RELEASE_TOKEN")
    );
    const tokenValue = Option.getOrUndefined(token);
    const healthUrl = health ? httpUrl(health) : httpUrl(email, "/readyz");
    const controllerUrl = httpUrl(controller);
    const secureController =
      controllerUrl?.protocol === "https:" ||
      controllerUrl?.hostname === "127.0.0.1";
    const serving =
      healthUrl &&
      servingAdapter(
        healthUrl,
        secureController &&
          controllerUrl &&
          tokenValue &&
          Redacted.value(tokenValue)
          ? { token: tokenValue, url: controllerUrl }
          : undefined
      );
    return trainingLive(serving).pipe(
      Layer.provide(layer({ ...DEFAULT_PG_CONFIG, url: db.value })),
      // oxlint-disable-next-line promise/prefer-await-to-then -- Effect layer recovery.
      Layer.catch(() => unreachable)
    );
  })
);
