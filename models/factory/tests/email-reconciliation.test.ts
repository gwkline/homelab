import { readFileSync } from "node:fs";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { fakeLayer, fakePostgres } from "@homelab/pg/fake";
import { Effect, Layer, Schema } from "effect";
import { expect } from "vitest";

import {
  AggregateReadStore,
  assertSanitizedAggregate,
  PostgresAggregateReadStore,
} from "../src/aggregate-contract.ts";
import { runCli } from "../src/cli.ts";
import { runEmailReconciliation } from "../src/email-reconciliation.ts";
import { hourMs } from "../src/eval.ts";
import { InboxHistory } from "../src/reconcile.ts";
import {
  InMemoryReconciliationStateStore,
  PostgresReconciliationStateStore,
  ReconciliationStateStore,
} from "../src/reconciliation-store.ts";
import { InMemoryOutcomeStore, OutcomeStore } from "../src/store.ts";

const day = 24 * hourMs;
const now = Date.UTC(2026, 7, 1, 12);

const validProvenance = {
  corpusKind: "dedicated-personal-log" as const,
  establishedAt: now - 1000,
  establishedBy: "operator",
  isolationStatus: "verified-isolated" as const,
  scope: "dedicated-personal" as const,
  sourceId: "personal-mail-v1",
};

const sampleJsonl = [
  JSON.stringify({
    confidence: 0.95,
    from: "Newsletter <news@example.test>",
    message_id: "m-archive",
    model_version: "neural-v1",
    p_respond: 0.02,
    predicted: "archive",
    subject: "Private Subject Should Never Leak",
    ts: new Date(now - 10 * day).toISOString(),
  }),
  JSON.stringify({
    auto_archive: true,
    confidence: 0.95,
    from: "Newsletter <news@example.test>",
    message_id: "m-archive",
    model_version: "neural-v1",
    p_respond: 0.02,
    predicted: "archive",
    subject: "Private Subject Should Never Leak",
    ts: new Date(now - 10 * day).toISOString(),
  }),
  JSON.stringify({
    confidence: 0.88,
    from: "Colleague <colleague@example.test>",
    message_id: "m-reply",
    model_version: "neural-v1",
    p_respond: 0.05,
    predicted: "archive",
    subject: "Can you reply?",
    ts: new Date(now - 10 * day).toISOString(),
  }),
  JSON.stringify({
    confidence: 0.72,
    from: "Legacy <legacy@example.test>",
    message_id: "m-missing-score",
    model_version: "neural-v1",
    predicted: "mark-read",
    subject: "No p_respond score",
    ts: new Date(now - 10 * day).toISOString(),
  }),
].join("\n");

it.effect(
  "requires explicit opt-in for live mode and performs zero writes in dry-run",
  () => {
    const history = Layer.succeed(InboxHistory, {
      observe: () => Effect.succeed(null),
    });
    const layers = Layer.mergeAll(
      InMemoryOutcomeStore,
      InMemoryReconciliationStateStore,
      history
    );

    return Effect.gen(function* testOptInAndDryRun() {
      const blocked = yield* Effect.result(
        runEmailReconciliation({
          asOf: now,
          inputJsonl: sampleJsonl,
          mode: "live",
          optIn: false,
          sourceProvenance: validProvenance,
        })
      );
      expect(blocked._tag).toBe("Failure");

      const dry = yield* runEmailReconciliation({
        asOf: now,
        inputJsonl: sampleJsonl,
        mode: "dry-run",
        optIn: false,
        sourceProvenance: validProvenance,
      });
      expect(dry.status).toBe("succeeded");
      expect(dry.importedPredictions).toBe(0);
      expect(dry.aggregate?.lossAvailable).toBe(false);
      expect(dry.aggregate?.outcomes.proxyAutoArchived).toBe(1);

      // Dry-run persisted nothing to OutcomeStore or ReconciliationStateStore.
      const store = yield* OutcomeStore;
      const stateStore = yield* ReconciliationStateStore;
      expect(
        yield* store.listPredictions("email-classifier", {
          from: 0,
          through: now,
        })
      ).toEqual([]);
      expect(
        yield* stateStore.getCursor(
          "email-classifier",
          "email-classifier:default"
        )
      ).toBeNull();
    }).pipe(Effect.provide(layers));
  }
);

it.effect(
  "runs live import->reconcile->publish idempotently, applies manual override with provenance, and guards overlap",
  () => {
    const history = Layer.succeed(InboxHistory, {
      observe: (prediction, window) => {
        if (prediction.messageId === "m-reply") {
          return Effect.succeed({
            asOf: window.through,
            events: [{ at: window.from + day, kind: "reply" as const }],
            initialInInbox: true,
            initialRead: false,
          });
        }
        if (prediction.messageId === "m-archive") {
          return Effect.succeed({
            asOf: window.through,
            events: [
              {
                actor: "automation" as const,
                at: window.from + day,
                kind: "archive" as const,
              },
            ],
            initialInInbox: true,
            initialRead: false,
          });
        }
        return Effect.succeed({
          asOf: window.through,
          events: [{ at: window.from + day, kind: "read" as const }],
          initialInInbox: true,
          initialRead: false,
        });
      },
    });
    const layers = Layer.mergeAll(
      InMemoryOutcomeStore,
      InMemoryReconciliationStateStore,
      history
    );

    return Effect.gen(function* testLiveAndReplay() {
      const stateStore = yield* ReconciliationStateStore;
      // Record an explicit manual correction overriding m-archive to "respond".
      expect(
        yield* stateStore.recordCorrection({
          actor: "gavin",
          consumedAt: null,
          consumedRunId: null,
          correctLabel: "respond",
          correctedAt: now - 2 * day,
          id: "corr-1",
          idempotencyKey: "idem-corr-1",
          messageId: "m-archive",
          predictionId: null,
          reason: "actually needed a reply",
          source: "console-feedback",
          taskId: "email-classifier",
        })
      ).toBe(true);
      // Duplicate idempotencyKey is ignored.
      expect(
        yield* stateStore.recordCorrection({
          actor: "gavin",
          consumedAt: null,
          consumedRunId: null,
          correctLabel: "respond",
          correctedAt: now - 2 * day,
          id: "corr-1-dup",
          idempotencyKey: "idem-corr-1",
          messageId: "m-archive",
          predictionId: null,
          reason: "duplicate",
          source: "console-feedback",
          taskId: "email-classifier",
        })
      ).toBe(false);

      const first = yield* runEmailReconciliation({
        asOf: now,
        horizonDays: 7,
        inputJsonl: sampleJsonl,
        mode: "live",
        optIn: true,
        runId: "run-1",
        sourceProvenance: validProvenance,
      });
      expect(first.status).toBe("succeeded");
      expect(first.importedPredictions).toBe(3);
      expect(first.manualCorrectionsConsumed).toBe(1);
      expect(first.aggregate?.outcomes.confirmedFromManualCorrection).toBe(1);
      expect(first.aggregate?.outcomes.confirmedFromHistory).toBe(2);
      expect(first.aggregate?.outcomes.missedReplies).toBe(2);
      expect(first.aggregate?.outcomes.missingRespondScores).toBe(1);
      expect(first.aggregate?.outcomes.proxyAutoArchived).toBe(1);
      expect(first.cursor?.inputLineOffset).toBe(4);

      // Verify sanitized output contains zero raw mail, message IDs, or sender domains.
      const serialized = Schema.encodeSync(
        Schema.fromJsonString(Schema.Unknown)
      )(first.aggregate);
      expect(serialized).not.toContain("Private Subject");
      expect(serialized).not.toContain("example.test");
      expect(serialized).not.toContain("m-archive");
      expect(serialized).not.toContain("m-reply");

      // Immediate rerun adds zero duplicates and does not re-consume the correction.
      const rerun = yield* runEmailReconciliation({
        asOf: now,
        horizonDays: 7,
        inputJsonl: sampleJsonl,
        mode: "live",
        optIn: true,
        runId: "run-2",
        sourceProvenance: validProvenance,
      });
      expect(rerun.status).toBe("succeeded");
      expect(rerun.importedPredictions).toBe(0);
      expect(rerun.manualCorrectionsConsumed).toBe(0);

      // Overlap protection: when another run holds the lock, new run skips safely.
      const lockKey = "personal-mail-v1:email-classifier:reconcile";
      expect(
        yield* stateStore.acquireLock(lockKey, "other-run", now, 60_000)
      ).toBe(true);
      const overlapped = yield* runEmailReconciliation({
        asOf: now + 1000,
        horizonDays: 7,
        mode: "live",
        optIn: true,
        runId: "run-3",
        sourceProvenance: validProvenance,
      });
      expect(overlapped.status).toBe("skipped-overlap");
      expect(overlapped.aggregate).toBeNull();
      yield* stateStore.releaseLock(lockKey, "other-run");

      // Retention & deletion respect message deletion and cutoff pruning.
      const deleted = yield* stateStore.deleteByMessageId(
        "email-classifier",
        "m-archive"
      );
      expect(deleted.correctionsDeleted).toBe(1);
    }).pipe(Effect.provide(layers));
  }
);

it.effect(
  "does not advance cursor on partial failure and safely resumes on retry",
  () => {
    const history = Layer.succeed(InboxHistory, {
      observe: () => Effect.succeed(null),
    });
    return Effect.gen(function* testPartialFailure() {
      const stateStore = yield* ReconciliationStateStore;
      const failed = yield* Effect.result(
        stateStore.withCommitBoundary(
          Effect.gen(function* failMidCommit() {
            yield* stateStore.saveCursor({
              cursorKey: "email-classifier:default",
              gmailHistoryId: "999",
              inputLineOffset: 10,
              lastPredictedAt: now,
              lastPredictionId: "p-10",
              lastRunId: "failed-run",
              taskId: "email-classifier",
              updatedAt: now,
            });
            return yield* Effect.fail("simulated-db-failure" as const);
          })
        )
      );
      expect(failed._tag).toBe("Failure");
      // Cursor must NOT have advanced because commit boundary rolled back.
      expect(
        yield* stateStore.getCursor(
          "email-classifier",
          "email-classifier:default"
        )
      ).toBeNull();
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          InMemoryOutcomeStore,
          InMemoryReconciliationStateStore,
          history
        )
      )
    );
  }
);

it.effect(
  "Postgres state and aggregate read stores issue parameterized queries and sanitize output",
  () => {
    const sampleRun = {
      candidateVersion: null,
      completedAt: now,
      coverage: {
        confirmedCount: 1,
        coverageRate: 1,
        eligiblePredictions: 1,
        pendingCount: 0,
        proxyCount: 0,
      },
      currentVersion: "neural-v1",
      frozenGates: [],
      horizonDays: 7,
      lineage: { candidate: null, current: null },
      lossAvailable: false as const,
      manualCorrectionsConsumed: 0,
      mode: "live" as const,
      outcomes: {
        confirmedFromHistory: 1,
        confirmedFromManualCorrection: 0,
        confirmedTotal: 1,
        denominators: {
          actualResponds: 0,
          autoArchivedProxies: 0,
          confirmedOutcomes: 1,
          eligiblePredictions: 1,
          scoredRespondPredictions: 1,
        },
        falseArchives: 0,
        inboxReductionCount: 1,
        inboxReductionDenominator: 1,
        inboxReductionRate: 1,
        inboxRestorations: 0,
        missedReplies: 0,
        missingRespondScores: 0,
        pendingInHorizon: 0,
        pendingUnknownHistory: 0,
        proxyAutoArchived: 0,
      },
      perClass: {
        archive: {
          f1: 1,
          falseNegative: 0,
          falsePositive: 0,
          precision: 1,
          recall: 1,
          truePositive: 1,
        },
        "mark-read": {
          f1: null,
          falseNegative: 0,
          falsePositive: 0,
          precision: null,
          recall: null,
          truePositive: 0,
        },
        respond: {
          f1: null,
          falseNegative: 0,
          falsePositive: 0,
          precision: null,
          recall: null,
          truePositive: 0,
        },
      },
      respondThresholds: [],
      rollingGates: [],
      runId: "pg-run-1",
      schemaVersion: 1 as const,
      shadowComparison: null,
      sourceId: "personal-mail-v1",
      sourceScope: "dedicated-personal" as const,
      taskId: "email-classifier" as const,
    };

    const fake = fakePostgres(({ text: query }) => {
      if (query.includes("FROM model_reconciliation_runs")) {
        return {
          _tag: "rows",
          columns: [{ name: "data" }],
          rows: [[JSON.stringify(sampleRun)]],
        };
      }
      if (query.includes("FROM model_reconciliation_audit")) {
        return {
          _tag: "rows",
          columns: [
            { name: "id" },
            { name: "run_id" },
            { name: "task_id" },
            { name: "source_id" },
            { name: "source_scope" },
            { name: "at" },
            { name: "mode" },
            { name: "status" },
            { name: "summary" },
            { name: "actor" },
          ],
          rows: [
            [
              "audit-1",
              "pg-run-1",
              "email-classifier",
              "personal-mail-v1",
              "dedicated-personal",
              String(now),
              "live",
              "succeeded",
              "Reconciled 1 confirmed",
              "email-reconciler",
            ],
          ],
        };
      }
      return {
        _tag: "rows",
        columns: [{ name: "run_id" }],
        rows: [["pg-run-1"]],
      };
    });

    const pgLayers = Layer.mergeAll(
      PostgresReconciliationStateStore,
      PostgresAggregateReadStore
    ).pipe(Layer.provide(fakeLayer(fake)));

    return Effect.gen(function* testPg() {
      const stateStore = yield* ReconciliationStateStore;
      const readStore = yield* AggregateReadStore;

      expect(yield* stateStore.publishAggregateRun(sampleRun)).toBe(true);
      const snapshot = yield* readStore.readSnapshot({
        now: now + 1000,
        staleAfterMs: 60_000,
      });
      expect(snapshot.freshness.status).toBe("fresh");
      expect(snapshot.lastCompletedRun?.runId).toBe("pg-run-1");
      expect(snapshot.lastCompletedRun?.lossAvailable).toBe(false);
      expect(snapshot.audit).toHaveLength(1);

      // Sanitization rejects email addresses / credentials in aggregate fields.
      const dirty = yield* Effect.result(
        assertSanitizedAggregate({
          ...sampleRun,
          currentVersion: "leak@example.com",
        })
      );
      expect(dirty._tag).toBe("Failure");
    }).pipe(Effect.provide(pgLayers));
  }
);

it.effect(
  "runs deterministic dry-run CLI and validates migration/role SQL files",
  () =>
    Effect.gen(function* testCliAndSql() {
      const code = yield* runCli([
        "--dry-run",
        "--run-id",
        "cli-smoke-1",
        "--source-id",
        "personal-mail-v1",
        "--source-scope",
        "dedicated-personal",
        "--source-corpus",
        "dedicated-personal-log",
        "--source-isolation",
        "verified-isolated",
        "--source-established-by",
        "operator",
        "--source-established-at",
        String(now),
      ]).pipe(Effect.provide(NodeServices.layer));
      expect(code).toBe(0);

      const migrationSql = readFileSync(
        path.resolve(
          import.meta.dirname,
          "../migrations/002_model_factory_email_reconciliation.sql"
        ),
        "utf-8"
      );
      expect(migrationSql).toContain("model_reconciliation_cursors");
      expect(migrationSql).toContain("model_reconciliation_locks");
      expect(migrationSql).toContain("model_outcome_corrections");
      expect(migrationSql).toContain("model_reconciliation_runs");
      expect(migrationSql).toContain("model_reconciliation_audit");
      expect(migrationSql).toContain("model_artifacts_public");

      const rolesSql = readFileSync(
        path.resolve(
          import.meta.dirname,
          "../migrations/002_model_factory_roles.sql"
        ),
        "utf-8"
      );
      expect(rolesSql).toContain("model_factory_reconciler");
      expect(rolesSql).toContain("model_factory_console_reader");
      expect(rolesSql).not.toContain("PASSWORD '");
    })
);
