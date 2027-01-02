import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  AggregateReadStore,
  InMemoryAggregateReadStore,
} from "../src/aggregate-contract.ts";
import type { EmailAggregateRunRecord } from "../src/aggregate-contract.ts";
import { runCli } from "../src/cli.ts";
import {
  runEmailReconciliation,
  scopeKeyForSource,
} from "../src/email-reconciliation.ts";
import {
  makeGmailInboxHistory,
  ReadOnlyMailTransport,
} from "../src/gmail-history.ts";
import { InboxHistory } from "../src/reconcile.ts";
import {
  InMemoryReconciliationStateStore,
  ReconciliationStateStore,
} from "../src/reconciliation-store.ts";
import {
  admitDedicatedPersonalSource,
  SourceIdSchema,
} from "../src/source-provenance.ts";
import type { SourceProvenance } from "../src/source-provenance.ts";
import { InMemoryOutcomeStore, OutcomeStore } from "../src/store.ts";

const now = 1_770_000_000_000;
const day = 24 * 3_600_000;

const directProvenance = {
  corpusKind: "dedicated-personal-log",
  establishedAt: now,
  isolationStatus: "verified-isolated",
  scope: "dedicated-personal",
  sourceId: "synthetic-source.v1",
} as const;

it.effect("rejects domain-like source IDs at schema and direct admission", () =>
  Effect.gen(function* rejectDomainSourceId() {
    const provenance = {
      ...directProvenance,
      establishedBy: "operator",
      sourceId: "sender.example.test",
    };
    const result = yield* Effect.result(
      admitDedicatedPersonalSource(provenance)
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { code: "invalid-source-id" },
    });
    expect(Schema.is(SourceIdSchema)(provenance.sourceId)).toBe(false);
    expect(Schema.is(SourceIdSchema)(directProvenance.sourceId)).toBe(true);
    expect(Schema.is(SourceIdSchema)("18c81bdbc123abcd")).toBe(false);
    expect(Schema.is(SourceIdSchema)("ya29.token-fixture")).toBe(false);
  })
);

it.effect(
  "publishes aggregates cleanly for dotted admitted source IDs like personal-mail.v1",
  () =>
    Effect.gen(function* testDottedSourceId() {
      yield* TestClock.setTime(now);
      const provenance: SourceProvenance = {
        corpusKind: "dedicated-personal-log",
        establishedAt: now,
        establishedBy: "operator",
        isolationStatus: "verified-isolated",
        scope: "dedicated-personal",
        sourceId: "personal-mail.v1",
      };
      const layers = Layer.mergeAll(
        InMemoryOutcomeStore,
        InMemoryReconciliationStateStore,
        Layer.succeed(InboxHistory, {
          observe: () => Effect.succeed(null),
        })
      );
      const dryRun = yield* runEmailReconciliation({
        asOf: now,
        horizonDays: 7,
        mode: "dry-run",
        optIn: false,
        runId: "dotted-source-dry",
        sourceProvenance: provenance,
      }).pipe(Effect.provide(layers));
      expect(dryRun.status).toBe("succeeded");
      expect(dryRun.aggregate?.sourceId).toBe("personal-mail.v1");

      const live = yield* runEmailReconciliation({
        asOf: now,
        horizonDays: 7,
        mode: "live",
        optIn: true,
        runId: "dotted-source-live",
        sourceProvenance: provenance,
      }).pipe(Effect.provide(layers));
      expect(live.status).toBe("succeeded");
      expect(live.aggregate?.sourceId).toBe("personal-mail.v1");
    })
);

it.effect(
  "rejects omitted attestation with a typed direct admission error",
  () =>
    Effect.gen(function* rejectMissingAttestation() {
      for (const provenance of [
        directProvenance,
        { ...directProvenance, establishedBy: undefined },
      ]) {
        const result = yield* Effect.result(
          admitDedicatedPersonalSource(provenance as SourceProvenance)
        );
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { code: "unverified-isolation" },
        });
      }
    })
);

const sampleInputJsonl = JSON.stringify({
  auto_archive: false,
  confidence: 0.9,
  label: "archive",
  message_id: "synthetic-msg-1",
  model_version: "v1",
  scores: { archive: 0.9, "mark-read": 0.08, respond: 0.02 },
  ts: new Date(now - 10 * day).toISOString(),
});

const makeRun = (
  runId: string,
  sourceId: string,
  completedAt: number
): EmailAggregateRunRecord => ({
  candidateVersion: null,
  completedAt,
  coverage: {
    confirmedCount: 1,
    coverageRate: 1,
    eligiblePredictions: 1,
    pendingCount: 0,
    proxyCount: 0,
  },
  currentVersion: "v1",
  frozenGates: [],
  horizonDays: 7,
  lineage: { candidate: null, current: null },
  lossAvailable: false,
  manualCorrectionsConsumed: 0,
  mode: "live",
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
    inboxReductionCount: 0,
    inboxReductionDenominator: 1,
    inboxReductionRate: 0,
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
  runId,
  schemaVersion: 1,
  shadowComparison: null,
  sourceId,
  sourceScope: "dedicated-personal",
  taskId: "email-classifier",
});

it.effect(
  "denies missing, ambiguous, shared, mixed-corpus, and post-retrieval-only sources with zero Gmail fetches or log imports",
  () => {
    let transportCalls = 0;
    let observeCalls = 0;

    const spyTransport = Layer.succeed(ReadOnlyMailTransport, {
      getMessageMetadata: () => {
        transportCalls += 1;
        return Effect.succeed(null);
      },
      getProfile: () => {
        transportCalls += 1;
        return Effect.succeed({ historyId: "1" });
      },
      getThread: () => {
        transportCalls += 1;
        return Effect.succeed(null);
      },
      listHistory: () => {
        transportCalls += 1;
        return Effect.succeed({
          history: [],
          historyId: "1",
          nextPageToken: null,
        });
      },
    });

    const spyHistory = Layer.succeed(InboxHistory, {
      observe: () => {
        observeCalls += 1;
        return Effect.succeed(null);
      },
    });

    const rejectedCases: readonly {
      readonly expectedCode: string;
      readonly provenance: SourceProvenance | null | undefined;
    }[] = [
      { expectedCode: "missing-provenance", provenance: undefined },
      { expectedCode: "missing-provenance", provenance: null },
      {
        expectedCode: "ambiguous-scope",
        provenance: {
          corpusKind: "unknown",
          establishedAt: now,
          establishedBy: "operator",
          isolationStatus: "verified-isolated",
          scope: "unknown",
          sourceId: "personal-mail-v1",
        },
      },
      {
        expectedCode: "shared-account-forbidden",
        provenance: {
          corpusKind: "shared-mailbox",
          establishedAt: now,
          establishedBy: "operator",
          isolationStatus: "verified-isolated",
          scope: "shared-account",
          sourceId: "shared-mail-v1",
        },
      },
      {
        expectedCode: "mixed-corpus-forbidden",
        provenance: {
          corpusKind: "historical-mixed-corpus",
          establishedAt: now,
          establishedBy: "operator",
          isolationStatus: "verified-isolated",
          scope: "mixed-corpus",
          sourceId: "legacy-corpus-v1",
        },
      },
      {
        expectedCode: "post-retrieval-only-forbidden",
        provenance: {
          corpusKind: "dedicated-personal-log",
          establishedAt: now,
          establishedBy: "operator",
          isolationStatus: "post-retrieval-only",
          scope: "dedicated-personal",
          sourceId: "personal-mail-v1",
        },
      },
      {
        expectedCode: "unverified-isolation",
        provenance: {
          corpusKind: "dedicated-personal-log",
          establishedAt: now,
          establishedBy: "operator",
          isolationStatus: "unverified",
          scope: "dedicated-personal",
          sourceId: "personal-mail-v1",
        },
      },
    ];

    const layers = Layer.mergeAll(
      InMemoryOutcomeStore,
      InMemoryReconciliationStateStore,
      spyHistory,
      spyTransport
    );

    return Effect.gen(function* testZeroFetchNegativeCases() {
      const outcomeStore = yield* OutcomeStore;
      const stateStore = yield* ReconciliationStateStore;

      for (const { expectedCode, provenance } of rejectedCases) {
        const gmailResult = yield* Effect.result(
          makeGmailInboxHistory({
            coverage: { coveredFrom: now - 15 * day, coveredThrough: now },
            sourceProvenance: provenance,
            startHistoryId: "1",
          })
        );
        expect(gmailResult._tag).toBe("Failure");
        if (gmailResult._tag === "Failure") {
          expect(gmailResult.failure.code).toBe(expectedCode);
        }

        const pipelineResult = yield* Effect.result(
          runEmailReconciliation({
            asOf: now,
            inputJsonl: sampleInputJsonl,
            mode: "live",
            optIn: true,
            sourceProvenance: provenance,
          })
        );
        expect(pipelineResult._tag).toBe("Failure");
        if (pipelineResult._tag === "Failure") {
          expect(pipelineResult.failure._tag).toBe("SourceProvenanceError");
          if (pipelineResult.failure._tag === "SourceProvenanceError") {
            expect(pipelineResult.failure.code).toBe(expectedCode);
          }
        }
      }

      // Raw email addresses are rejected as sourceId.
      const emailIdResult = yield* Effect.result(
        admitDedicatedPersonalSource({
          corpusKind: "dedicated-personal-log",
          establishedAt: now,
          establishedBy: "operator",
          isolationStatus: "verified-isolated",
          scope: "dedicated-personal",
          sourceId: "owner@example.test",
        })
      );
      expect(emailIdResult._tag).toBe("Failure");

      // CLI rejects missing provenance BEFORE reading --input (non-existent path proves zero file read).
      const cliMissing = yield* Effect.result(
        runCli([
          "--dry-run",
          "--input",
          "/nonexistent/should-never-be-read.jsonl",
        ]).pipe(Effect.provide(NodeServices.layer))
      );
      expect(cliMissing._tag).toBe("Failure");

      // CLI rejects omitted or unparseable attestation fields.
      const cliMissingAttestation = yield* Effect.result(
        runCli([
          "--dry-run",
          "--source-id",
          "personal-mail-v1",
          "--source-scope",
          "dedicated-personal",
          "--source-corpus",
          "dedicated-personal-log",
          "--source-isolation",
          "verified-isolated",
          "--input",
          "/nonexistent/should-never-be-read.jsonl",
        ]).pipe(Effect.provide(NodeServices.layer))
      );
      expect(cliMissingAttestation._tag).toBe("Failure");

      const cliBadTimestamp = yield* Effect.result(
        runCli([
          "--dry-run",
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
          "not-a-timestamp",
          "--input",
          "/nonexistent/should-never-be-read.jsonl",
        ]).pipe(Effect.provide(NodeServices.layer))
      );
      expect(cliBadTimestamp._tag).toBe("Failure");

      // Zero fetches, zero observations, zero imported predictions, zero cursors.
      expect(transportCalls).toBe(0);
      expect(observeCalls).toBe(0);
      expect(
        yield* outcomeStore.listPredictions("email-classifier", {
          from: 0,
          through: now,
        })
      ).toEqual([]);
      expect(
        yield* stateStore.getCursor(
          "email-classifier",
          scopeKeyForSource("email-classifier:default", "personal-mail-v1")
        )
      ).toBeNull();
    }).pipe(Effect.provide(layers));
  }
);

it.effect(
  "isolates aggregate runs and audit entries per dedicated-personal sourceId",
  () => {
    const runA = makeRun("run-a", "personal-mail-a", now - 1000);
    const runB = makeRun("run-b", "personal-mail-b", now);

    const storeLayer = InMemoryAggregateReadStore({
      audit: [
        {
          actor: "email-reconciler",
          at: now - 1000,
          id: `audit-${"a".repeat(64)}`,
          mode: "live",
          runId: "run-a",
          sourceId: "personal-mail-a",
          sourceScope: "dedicated-personal",
          status: "succeeded",
          summary: "reconciled",
          taskId: "email-classifier",
        },
        {
          actor: "email-reconciler",
          at: now,
          id: `audit-${"b".repeat(64)}`,
          mode: "live",
          runId: "run-b",
          sourceId: "personal-mail-b",
          sourceScope: "dedicated-personal",
          status: "succeeded",
          summary: "reconciled",
          taskId: "email-classifier",
        },
      ],
      auditCountsByRun: new Map([
        [runA, 1],
        [runB, 2],
      ]),
      runs: [runA, runB],
    });

    return Effect.gen(function* testIsolation() {
      const readStore = yield* AggregateReadStore;

      const snapA = yield* readStore.readSnapshot({
        now: now + 500,
        sourceId: "personal-mail-a",
      });
      expect(snapA.sourceId).toBe("personal-mail-a");
      expect(snapA.runs.map((r) => r.runId)).toEqual(["run-a"]);
      expect(snapA.audit.map((a) => a.id)).toEqual([`audit-${"a".repeat(64)}`]);
      expect(snapA.lastCompletedRun?.sourceId).toBe("personal-mail-a");

      const snapB = yield* readStore.readSnapshot({
        now: now + 500,
        sourceId: "personal-mail-b",
      });
      expect(snapB.sourceId).toBe("personal-mail-b");
      expect(snapB.runs.map((r) => r.runId)).toEqual(["run-b"]);
      expect(snapB.audit.map((a) => a.id)).toEqual([`audit-${"b".repeat(64)}`]);

      const snapUnknown = yield* readStore.readSnapshot({
        now: now + 500,
        sourceId: "personal-mail-c",
      });
      expect(snapUnknown.runs).toEqual([]);
      expect(snapUnknown.sourceId).toBeNull();
      expect(snapUnknown.audit).toEqual([]);
      expect(snapUnknown.freshness.status).toBe("empty");
      expect(snapUnknown.lastCompletedRun).toBeNull();

      // Unscoped snapshot must leave sourceId=null rather than misattributing mixed-source activity.
      const snapUnscoped = yield* readStore.readSnapshot({ now: now + 500 });
      expect(snapUnscoped.sourceId).toBeNull();
      expect(snapUnscoped.runs).toHaveLength(2);
    }).pipe(Effect.provide(storeLayer));
  }
);

it.effect(
  "isolates predictions, cursors, runs, and audit when two sources share one store, date window, cursorKey, and runId",
  () => {
    const history = Layer.succeed(InboxHistory, {
      observe: (_prediction, window) =>
        Effect.succeed({
          asOf: window.through,
          events: [{ at: window.from + day, kind: "reply" as const }],
          initialInInbox: true,
          initialRead: false,
        }),
    });

    const jsonlA = JSON.stringify({
      auto_archive: false,
      confidence: 0.9,
      from: "Synthetic A <a@example.test>",
      message_id: "source-a-msg-1",
      model_version: "v1",
      p_respond: 0.05,
      predicted: "archive",
      subject: "Synthetic A",
      ts: new Date(now - 10 * day).toISOString(),
    });
    const jsonlB = [
      JSON.stringify({
        auto_archive: false,
        confidence: 0.9,
        from: "Synthetic B1 <b1@example.test>",
        message_id: "source-b-msg-1",
        model_version: "v1",
        p_respond: 0.05,
        predicted: "archive",
        subject: "Synthetic B1",
        ts: new Date(now - 10 * day).toISOString(),
      }),
      JSON.stringify({
        auto_archive: false,
        confidence: 0.9,
        from: "Synthetic B2 <b2@example.test>",
        message_id: "source-b-msg-2",
        model_version: "v1",
        p_respond: 0.05,
        predicted: "archive",
        subject: "Synthetic B2",
        ts: new Date(now - 10 * day).toISOString(),
      }),
    ].join("\n");

    const layers = Layer.mergeAll(
      InMemoryOutcomeStore,
      InMemoryReconciliationStateStore,
      history
    );

    return Effect.gen(function* testMultiSourceIsolation() {
      yield* TestClock.setTime(now);
      const outcomeStore = yield* OutcomeStore;

      // Seed an untagged legacy mixed-corpus prediction in the same window.
      yield* outcomeStore.recordPrediction({
        artifactId: null,
        id: "legacy-mixed-msg",
        messageId: "legacy-mixed-msg",
        modelVersion: "legacy-v0",
        predicted: "archive",
        predictedAt: now - 10 * day,
        respondScore: 0.05,
        senderDomain: "example.test",
        taskId: "email-classifier",
      });

      const resA = yield* runEmailReconciliation({
        asOf: now,
        cursorKey: "shared-custom-cursor",
        horizonDays: 7,
        inputJsonl: jsonlA,
        mode: "live",
        optIn: true,
        runId: "shared-run-id",
        sourceProvenance: {
          corpusKind: "dedicated-personal-log",
          establishedAt: now - 1000,
          establishedBy: "operator",
          isolationStatus: "verified-isolated",
          scope: "dedicated-personal",
          sourceId: "personal-mail-a",
        },
      });
      expect(resA.status).toBe("succeeded");
      expect(resA.importedPredictions).toBe(1);
      expect(resA.aggregate?.sourceId).toBe("personal-mail-a");
      expect(resA.aggregate?.coverage.eligiblePredictions).toBe(1);

      const resB = yield* runEmailReconciliation({
        asOf: now,
        cursorKey: "shared-custom-cursor",
        horizonDays: 7,
        inputJsonl: jsonlB,
        mode: "live",
        optIn: true,
        runId: "shared-run-id",
        sourceProvenance: {
          corpusKind: "dedicated-personal-log",
          establishedAt: now - 1000,
          establishedBy: "operator",
          isolationStatus: "verified-isolated",
          scope: "dedicated-personal",
          sourceId: "personal-mail-b",
        },
      });
      expect(resB.status).toBe("succeeded");
      expect(resB.importedPredictions).toBe(2);
      expect(resB.aggregate?.sourceId).toBe("personal-mail-b");
      // Strictly 2 eligible predictions (zero bleed from source A or untagged legacy row).
      expect(resB.aggregate?.coverage.eligiblePredictions).toBe(2);
      expect(resA.cursor?.cursorKey).not.toBe(resB.cursor?.cursorKey);
    }).pipe(Effect.provide(layers));
  }
);
