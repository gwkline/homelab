import { readFileSync } from "node:fs";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { fakeLayer, fakePostgres } from "@homelab/pg/fake";
import {
  ConfigProvider,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Ref,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  AggregateReadStore,
  makeInMemoryAggregateReadStore,
  assertSanitizedAggregate,
  sanitizeAggregateAuditEntry,
  PostgresAggregateReadStore,
} from "../src/aggregate-contract.ts";
import { runCli } from "../src/cli.ts";
import {
  runEmailReconciliation,
  scopeKeyForSource,
} from "../src/email-reconciliation.ts";
import { hourMs } from "../src/eval.ts";
import {
  makeGmailInboxHistory,
  ReadOnlyMailTransport,
} from "../src/gmail-history.ts";
import type { ArtifactRecord } from "../src/promote.ts";
import {
  InboxHistory,
  ingestTriageLog,
  reconcileTriage,
} from "../src/reconcile.ts";
import {
  InMemoryReconciliationStateStore,
  makeInMemoryReconciliationStateStore,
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

const liveConfig = {
  asOf: now,
  mode: "live",
  optIn: true,
  sourceProvenance: validProvenance,
} as const;

const reconciliationLayers = Layer.mergeAll(
  Layer.effectDiscard(TestClock.setTime(now)),
  InMemoryOutcomeStore,
  InMemoryReconciliationStateStore,
  Layer.succeed(InboxHistory, { observe: () => Effect.succeed(null) })
);

const defaultCursorKey = () =>
  scopeKeyForSource("email-classifier:default", validProvenance.sourceId);

it.effect("refuses a maximum cutoff without publishing during overlap", () =>
  Effect.gen(function* refuseOverlap() {
    const { ref, service } = yield* makeInMemoryReconciliationStateStore;
    const lock = scopeKeyForSource(
      "email-classifier:reconcile",
      validProvenance.sourceId
    );
    expect(yield* service.acquireLock(lock, "holder", now, 60_000)).toBe(true);
    const before = yield* Ref.get(ref);
    const result = yield* Effect.result(
      runEmailReconciliation({
        ...liveConfig,
        asOf: 8_640_000_000_000_000,
        runId: "max-overlap",
      }).pipe(Effect.provideService(ReconciliationStateStore, service))
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: {
        message: expect.stringContaining("5-minute future-timestamp bound"),
      },
    });
    expect(yield* Ref.get(ref)).toEqual(before);
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "applies the live future bound to direct run and audit publication",
  () =>
    Effect.gen(function* refuseDirectPublication() {
      const { ref, service } = yield* makeInMemoryReconciliationStateStore;
      yield* runEmailReconciliation({
        ...liveConfig,
        asOf: now + 300_000,
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      const before = yield* Ref.get(ref);
      const [run] = before.runs.values();
      const [audit] = before.audit;
      if (!run || !audit) {
        throw new Error("Missing boundary publication");
      }
      const refused = {
        _tag: "Failure",
        failure: { _tag: "ReconciliationPublicationError" },
      };
      expect(
        yield* Effect.result(
          service.publishAggregateRun({
            ...run,
            completedAt: now + 300_001,
            runId: "future-cutoff",
          })
        )
      ).toMatchObject(refused);
      for (const status of [
        "succeeded",
        "failed",
        "skipped-overlap",
      ] as const) {
        expect(
          yield* Effect.result(
            service.appendAudit({
              ...audit,
              at: now + 300_001,
              id: `audit-${"f".repeat(64)}`,
              status,
              summary: status === "succeeded" ? "reconciled" : status,
            })
          )
        ).toMatchObject(refused);
      }
      expect(yield* Ref.get(ref)).toEqual(before);
    }).pipe(Effect.provide(reconciliationLayers))
);

const cliSource = [
  "--as-of",
  String(now),
  "--source-id",
  validProvenance.sourceId,
  "--source-scope",
  validProvenance.scope,
  "--source-corpus",
  validProvenance.corpusKind,
  "--source-isolation",
  validProvenance.isolationStatus,
  "--source-established-by",
  validProvenance.establishedBy,
  "--source-established-at",
  String(validProvenance.establishedAt),
];

const fixtureCli = (args: readonly string[], input = sampleJsonl) =>
  runCli([...cliSource, ...args]).pipe(
    Effect.provide(
      FileSystem.layerNoop({ readFileString: () => Effect.succeed(input) })
    )
  );

const [fixtureRow = ""] = sampleJsonl.split("\n");
for (const [flag, value, mode] of [
  ["--as-of", "oops"],
  ["--horizon-days", "1.9"],
  ["--gmail-history-id", "oops"],
  ["--gmail-history-id", "0"],
  ["--gmail-history-id", "oops", "--live"],
  ["--from", "oops"],
  ["--from", "1.9"],
  ["--from", "-1"],
  ["--from", "NaN"],
  ["--from", "Infinity"],
] satisfies readonly (readonly [string, string, string?])[]) {
  it.effect(`rejects invalid ${flag} ${value} in ${mode ?? "--dry-run"}`, () =>
    Effect.gen(function* rejectInvalidFlag() {
      const args = [...cliSource, mode ?? "--dry-run"];
      if (flag === "--as-of") {
        args[1] = value;
      } else {
        args.push(flag, value);
      }
      const result = yield* Effect.result(
        runCli(args).pipe(Effect.provide(FileSystem.layerNoop({})))
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { code: "invalid-config" },
      });
    })
  );
}

it.effect("keeps a concurrent correction when an unrelated commit fails", () =>
  Effect.gen(function* preserveCorrection() {
    const { service } = yield* makeInMemoryReconciliationStateStore;
    const paused = yield* Deferred.make<null>();
    const resume = yield* Deferred.make<null>();
    const correction = {
      actor: "operator",
      consumedAt: null,
      consumedRunId: null,
      correctLabel: "respond",
      correctedAt: now,
      messageId: "fixture",
      predictionId: null,
      reason: "",
      source: "operator",
      sourceId: validProvenance.sourceId,
      taskId: "email-classifier",
    } as const;
    const commit = yield* service
      .withCommitBoundary(
        service
          .recordCorrection({
            ...correction,
            id: "rolled-back",
            idempotencyKey: "rolled-back",
          })
          .pipe(
            Effect.andThen(Deferred.succeed(paused, null)),
            Effect.andThen(Deferred.await(resume)),
            Effect.andThen(Effect.fail("rollback"))
          )
      )
      .pipe(Effect.result, Effect.forkChild);
    yield* Deferred.await(paused);
    expect(
      yield* service.recordCorrection({
        ...correction,
        id: "independent",
        idempotencyKey: "independent",
      })
    ).toBe(true);
    yield* Deferred.succeed(resume, null);
    expect((yield* Fiber.join(commit))._tag).toBe("Failure");
    const remaining = yield* service.listCorrections(
      "email-classifier",
      validProvenance.sourceId
    );
    expect(remaining.map(({ id }) => id)).toEqual(["independent"]);
  })
);

it.effect(
  "wraps bounded rotation without lowering the durable checkpoint despite new arrivals",
  () =>
    Effect.gen(function* rotateWithArrivals() {
      const observed: string[] = [];
      const history = Layer.succeed(InboxHistory, {
        observe: (prediction) =>
          Effect.sync(() => {
            observed.push(prediction.messageId);
            return null;
          }),
      });
      const row = (id: string, position: number) =>
        fixtureRow
          .replace("m-archive", id)
          .replace(
            new Date(now - 10 * day).toISOString(),
            new Date(now - 10 * day + position).toISOString()
          );
      let inputJsonl = ["a", "b", "c"].map(row).join("\n");
      const initial = yield* runEmailReconciliation({
        ...liveConfig,
        inputJsonl,
        runId: "seed-arrivals",
      });
      let position = initial.cursor?.lastPredictedAt ?? 0;
      for (let index = 0; index < 7; index += 1) {
        inputJsonl += `\n${row(`new-${index}`, 3 + index)}`;
        const next = yield* runEmailReconciliation({
          ...liveConfig,
          inputJsonl,
          maxBatchSize: 1,
          runId: `arrivals-${index}`,
        }).pipe(Effect.provide(history));
        expect(next.cursor?.lastPredictedAt).toBeGreaterThanOrEqual(position);
        position = next.cursor?.lastPredictedAt ?? 0;
      }
      expect(observed.filter((id) => id === "a")).toHaveLength(2);
      expect(observed.filter((id) => id === "b")).toHaveLength(2);
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "generates an independent opaque default run ID after a clock rollback",
  () =>
    Effect.gen(function* olderProcessClock() {
      yield* TestClock.setTime(now - 1);
      const priorId = `email-reconcile-${now}-t${String(now).padStart(15, "0")}-s000000`;
      yield* runEmailReconciliation({ ...liveConfig, runId: priorId });
      const next = yield* runEmailReconciliation(liveConfig);
      expect(next.runId).not.toEqual(priorId);
      expect(next.runId).toMatch(/^email-reconcile-[a-z0-9_-]{22}$/iu);
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "deletes referencing draft edits in the retention transaction before predictions",
  () => {
    const statements: string[] = [];
    const fake = fakePostgres(({ text: query }) => {
      statements.push(query);
      return { _tag: "rows", columns: [], rows: [] };
    });
    return Effect.gen(function* retention() {
      const state = yield* ReconciliationStateStore;
      yield* state.pruneBefore("email-classifier", now);
      const drafts = statements.findIndex((query) =>
        query.includes("DELETE FROM model_draft_edits")
      );
      const predictions = statements.findIndex((query) =>
        query.includes("DELETE FROM model_predictions")
      );
      expect(drafts).toBeGreaterThan(-1);
      expect(drafts).toBeLessThan(predictions);
      expect(statements[drafts]).toMatch(
        /USING model_predictions.*prediction_id = p\.id.*p\.task_id.*p\.predicted_at/su
      );
    }).pipe(
      Effect.provide(
        PostgresReconciliationStateStore.pipe(Layer.provide(fakeLayer(fake)))
      )
    );
  }
);
for (const [index, input] of [
  "{not-json",
  "{}",
  ...["NaN", "Infinity", "-0.1", "1.5"].map((score) =>
    fixtureRow.replace('"p_respond":0.02', `"p_respond":${score}`)
  ),
].entries()) {
  it.effect(`rejects malformed dry-run CLI input variant ${index}`, () =>
    Effect.gen(function* invalidDryInput() {
      const result = yield* Effect.result(
        fixtureCli(["--dry-run", "--input", "fixture"], input)
      );
      expect(result._tag).toBe("Failure");
    })
  );
}

for (const args of [
  ["--dr-run"],
  ["--input"],
  ["--batch-size"],
  ...["oops", "NaN", "Infinity", "1.5", "0", "9007199254740992"].map((size) => [
    "--batch-size",
    size,
  ]),
  ["--dry-run", "--live"],
]) {
  it.effect(`rejects invalid CLI arguments ${args.join(" ")}`, () =>
    Effect.gen(function* invalidFlags() {
      const result = yield* Effect.result(fixtureCli(args));
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { code: "invalid-config" },
      });
    })
  );
}

it.effect(
  "dry-run previews eligible input without persisting predictions or reconciliation state",
  () =>
    Effect.gen(function* dryRunInput() {
      const { ref, service } = yield* makeInMemoryReconciliationStateStore;
      const store = yield* OutcomeStore;
      const preview = yield* runEmailReconciliation({
        ...liveConfig,
        inputJsonl: sampleJsonl,
        mode: "dry-run",
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      expect(preview.aggregate?.coverage.eligiblePredictions).toBe(3);
      expect(preview.importedPredictions).toBe(0);
      expect(
        yield* store.listPredictions("email-classifier", {
          from: 0,
          through: now,
        })
      ).toEqual([]);
      const state = yield* Ref.get(ref);
      expect(
        state.cursors.size +
          state.runs.size +
          state.audit.length +
          state.locks.size
      ).toBe(0);
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "rejects or reuses a replayed run without advancing the checkpoint",
  () =>
    Effect.gen(function* replayRun() {
      const first = yield* runEmailReconciliation({
        ...liveConfig,
        inputJsonl: sampleJsonl,
        maxBatchSize: 2,
        runId: "partial",
      });
      const replay = yield* Effect.result(
        runEmailReconciliation({
          ...liveConfig,
          inputJsonl: sampleJsonl,
          maxBatchSize: 3,
          runId: "partial",
        })
      );
      if (replay._tag === "Success") {
        expect(replay.success.aggregate).toEqual(first.aggregate);
      }
      const state = yield* ReconciliationStateStore;
      expect(
        yield* state.getCursor("email-classifier", defaultCursorKey())
      ).toEqual(first.cursor);
      const lockKey = scopeKeyForSource(
        "email-classifier:reconcile",
        validProvenance.sourceId
      );
      yield* TestClock.setTime(now);
      expect(yield* state.acquireLock(lockKey, "other", now, 1000)).toBe(true);
      const overlappingReplay = yield* Effect.result(
        runEmailReconciliation({ ...liveConfig, runId: "partial" })
      );
      expect(overlappingReplay._tag).toBe("Failure");
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect("keeps the input offset on an empty invocation", () =>
  Effect.gen(function* emptyInput() {
    const first = yield* runEmailReconciliation({
      ...liveConfig,
      inputJsonl: sampleJsonl,
      runId: "seed-offset",
    });
    const empty = yield* runEmailReconciliation({
      ...liveConfig,
      runId: "empty-offset",
    });
    expect(first.cursor?.inputLineOffset).toBe(4);
    expect(empty.cursor?.inputLineOffset).toBe(4);
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect("bounds live observations of stored unresolved predictions", () =>
  Effect.gen(function* boundedObservations() {
    yield* runEmailReconciliation({
      ...liveConfig,
      inputJsonl: sampleJsonl,
      runId: "seed-pending",
    });
    let observed = 0;
    const second = yield* runEmailReconciliation(
      { ...liveConfig, maxBatchSize: 1, runId: "batch-one" },
      { getLatestGmailHistoryId: () => Effect.succeed("102") }
    ).pipe(
      Effect.provideService(InboxHistory, {
        observe: () =>
          Effect.sync(() => {
            observed += 1;
            return null;
          }),
      })
    );
    expect(observed).toBe(1);
    expect(second.aggregate?.coverage.pendingCount).toBe(3);
    expect(second.cursor?.gmailHistoryId).toBeNull();
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "rotates bounded observations past unresolved older predictions",
  () =>
    Effect.gen(function* rotateBoundedObservations() {
      yield* runEmailReconciliation({
        ...liveConfig,
        inputJsonl: sampleJsonl,
        runId: "seed-rotate",
      });
      const observedMessages: string[] = [];
      const historyLayer = Layer.succeed(InboxHistory, {
        observe: (prediction, window) =>
          Effect.sync(() => {
            observedMessages.push(prediction.messageId);
            if (prediction.messageId === "m-reply") {
              return {
                asOf: window.through,
                events: [
                  { at: prediction.predictedAt + hourMs, kind: "reply" },
                ],
                initialInInbox: true,
                initialRead: false,
              };
            }
            return null;
          }),
      });
      const batch1 = yield* runEmailReconciliation({
        ...liveConfig,
        maxBatchSize: 1,
        runId: "rotate-1",
      }).pipe(Effect.provide(historyLayer));
      const batch2 = yield* runEmailReconciliation({
        ...liveConfig,
        maxBatchSize: 1,
        runId: "rotate-2",
      }).pipe(Effect.provide(historyLayer));
      const batch3 = yield* runEmailReconciliation({
        ...liveConfig,
        maxBatchSize: 1,
        runId: "rotate-3",
      }).pipe(Effect.provide(historyLayer));
      expect(observedMessages).toEqual([
        "m-archive",
        "m-missing-score",
        "m-reply",
      ]);
      expect(batch1.aggregate?.outcomes.confirmedTotal).toBe(0);
      expect(batch2.aggregate?.outcomes.confirmedTotal).toBe(0);
      expect(batch3.aggregate?.outcomes.confirmedTotal).toBe(1);
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "continues batched live runs with the same fixed asOf when runId is omitted",
  () =>
    Effect.gen(function* fixedCutoffContinuation() {
      const first = yield* runEmailReconciliation({
        ...liveConfig,
        inputJsonl: sampleJsonl,
        maxBatchSize: 2,
      });
      const second = yield* runEmailReconciliation({
        ...liveConfig,
        inputJsonl: sampleJsonl,
        maxBatchSize: 2,
      });
      expect(second.runId).not.toEqual(first.runId);
      expect(first.cursor?.inputLineOffset).toBe(2);
      expect(second.cursor?.inputLineOffset).toBe(4);
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "restores all reconciliation state when a commit defects after writing",
  () =>
    Effect.gen(function* rollbackDefect() {
      const { ref, service } = yield* makeInMemoryReconciliationStateStore;
      const before = yield* Ref.get(ref);
      const result = yield* Effect.exit(
        runEmailReconciliation({
          ...liveConfig,
          runId: "defect",
        }).pipe(
          Effect.provideService(ReconciliationStateStore, {
            ...service,
            publishAggregateRun: (run, entry) =>
              service
                .publishAggregateRun(run, entry)
                .pipe(Effect.andThen(Effect.die("commit defect"))),
          })
        )
      );
      expect(result._tag).toBe("Failure");
      expect(yield* Ref.get(ref)).toEqual(before);
    }).pipe(Effect.provide(reconciliationLayers))
);

it("limits the public artifact metrics projection to factory metric keys", () => {
  const migration = readFileSync(
    new URL(
      "../migrations/002_model_factory_email_reconciliation.sql",
      import.meta.url
    ),
    "utf-8"
  );
  const [, artifactView] = migration.split(
    /CREATE (?:OR REPLACE )?VIEW model_artifacts_public AS/u
  );
  expect(artifactView).not.toMatch(/data->'metrics' AS metrics/u);
  expect(artifactView).toContain(
    "WHERE key IN ('respond-recall', 'rubric-score', 'draft-accepted')"
  );
  expect(artifactView).toContain("jsonb_typeof(value) = 'number'");
});

it("checks for incompatible reconciliation schema before applying migration DDL", () => {
  const sql = readFileSync(
    new URL(
      "../migrations/002_model_factory_email_reconciliation.sql",
      import.meta.url
    ),
    "utf-8"
  );
  expect(sql).toMatch(/^BEGIN;[\s\S]+COMMIT;\s*$/u);
  const [preflight] = sql.split("CREATE TABLE");
  expect(preflight).toMatch(/RAISE EXCEPTION/u);
  expect(preflight).toContain("outcome_corrections");
  expect(preflight).toContain("pg_get_constraintdef");
});

it("restricts public artifact lineage to typed registry metadata", () => {
  const migration = readFileSync(
    new URL(
      "../migrations/002_model_factory_email_reconciliation.sql",
      import.meta.url
    ),
    "utf-8"
  );
  const [, view] = migration.split(
    /CREATE (?:OR REPLACE )?VIEW model_artifacts_public AS/u
  );
  expect(view).toContain(
    "WHERE id COLLATE \"C\" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'"
  );
  expect(view).toContain(
    "AND model_version COLLATE \"C\" ~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$'"
  );
  expect(view).toContain("parent_id IS NULL OR parent_id COLLATE");
  expect(view).toContain("data->>'datasetDigest' ~ '^sha256:");
  expect(view).toContain(
    "data->>'registryNamespace' = 'personal-models/' || task_id"
  );
});

it.effect("rejects audit IDs outside the generated digest namespace", () =>
  Effect.gen(function* rejectsAuditId() {
    const { ref, service } = yield* makeInMemoryReconciliationStateStore;
    yield* runEmailReconciliation(liveConfig).pipe(
      Effect.provideService(ReconciliationStateStore, service)
    );
    const [audit] = (yield* Ref.get(ref)).audit;
    if (audit === undefined) {
      throw new Error("Missing audit");
    }
    expect(
      (yield* Effect.result(
        sanitizeAggregateAuditEntry({
          ...audit,
          id: "synthetic-office-appointment",
        })
      ))._tag
    ).toBe("Failure");
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect("rejects an invalid snapshot source even when no rows match", () =>
  Effect.gen(function* rejectsSnapshotSource() {
    const { service } = yield* makeInMemoryAggregateReadStore();
    expect(
      (yield* Effect.result(
        service.readSnapshot({ sourceId: "subject= synthetic fixture" })
      ))._tag
    ).toBe("Failure");
    expect(
      (yield* service.readSnapshot({
        sourceId: "synthetic-office-appointment",
      })).sourceId
    ).toBeNull();
  })
);

it.effect(
  "publishes identifier metadata from options and registry, not mail or scores",
  () =>
    Effect.gen(function* identifierProvenance() {
      const { ref, service } = yield* makeInMemoryReconciliationStateStore;
      const store = yield* OutcomeStore;
      const messageId = "synthetic-office-appointment";
      const privateVersion = "synthetic-budget-review-thursday";
      const threadId = "synthetic-private-thread";
      const predictedAt = now - 10 * day;
      const current: ArtifactRecord = {
        artifactId: "factory-current",
        createdAt: predictedAt - day,
        datasetDigest: `sha256:${"a".repeat(64)}`,
        gitSha: "a".repeat(40),
        metrics: {},
        modelVersion: "v1.2.3+build.7",
        parentArtifactId: null,
        registryNamespace: "personal-models/email-classifier",
        specDigest: `sha256:${"b".repeat(64)}`,
        stage: "promote",
        stageStartedAt: predictedAt,
        taskId: "email-classifier",
      };
      const candidate = {
        ...current,
        artifactId: "sha-0123456789abcdef",
        modelVersion: "v1.2.4",
        parentArtifactId: current.artifactId,
        stage: "shadow" as const,
      };
      yield* store.registerArtifact(current);
      yield* store.registerArtifact(candidate);
      const prediction = {
        artifactId: current.artifactId,
        id: "stored-current-prediction",
        messageId,
        modelVersion: privateVersion,
        predicted: "archive",
        predictedAt,
        respondScore: 0.2,
        senderDomain: null,
        sourceId: validProvenance.sourceId,
        taskId: "email-classifier",
      } as const;
      yield* store.recordPrediction(prediction);
      const message = {
        id: messageId,
        internalDateMs: predictedAt,
        labelIds: ["INBOX"],
        threadId,
      };
      const adapter = yield* makeGmailInboxHistory({
        coverage: { coveredFrom: predictedAt, coveredThrough: now },
        sourceProvenance: validProvenance,
        startHistoryId: "100",
      }).pipe(
        Effect.provideService(ReadOnlyMailTransport, {
          getMessageMetadata: () => Effect.succeed(message),
          getProfile: () => Effect.succeed({ historyId: "102" }),
          getThread: () =>
            Effect.succeed({
              id: threadId,
              messages: [
                message,
                {
                  ...message,
                  id: "synthetic-reply",
                  internalDateMs: predictedAt + day,
                  labelIds: ["SENT"],
                },
              ],
            }),
          listHistory: () =>
            Effect.succeed({
              history: [],
              historyId: "102",
              nextPageToken: null,
            }),
        })
      );
      const result = yield* runEmailReconciliation(
        {
          ...liveConfig,
          candidateArtifactId: candidate.artifactId,
          currentArtifactId: current.artifactId,
          inputJsonl: yield* Schema.encodeEffect(
            Schema.fromJsonString(Schema.Unknown)
          )({
            confidence: 0.8,
            from: "synthetic-private-sender@example.test",
            message_id: messageId,
            model_version: privateVersion,
            p_respond: 0.2,
            predicted: "archive",
            subject: "synthetic-private-subject",
            ts: new Date(predictedAt).toISOString(),
          }),
          runId: "operator-run",
        },
        {
          candidatePredictions: [
            {
              ...prediction,
              artifactId: candidate.artifactId,
              id: "synthetic-shadow-payload",
            },
          ],
          getLatestGmailHistoryId: adapter.latestHistoryId,
        }
      ).pipe(
        Effect.provideService(InboxHistory, adapter.service),
        Effect.provideService(ReconciliationStateStore, service)
      );
      expect(result.aggregate?.outcomes.confirmedFromHistory).toBeGreaterThan(
        0
      );
      expect(result.aggregate?.shadowComparison?.matchedEligibleCount).toBe(1);
      const { audit, runs } = yield* Ref.get(ref);
      expect([...runs.values()]).toMatchObject([
        {
          candidateVersion: candidate.modelVersion,
          currentVersion: current.modelVersion,
          lineage: {
            candidate: { artifactId: candidate.artifactId },
            current: { artifactId: current.artifactId },
          },
          runId: "operator-run",
          shadowComparison: {
            candidate: {
              artifactId: candidate.artifactId,
              modelVersion: candidate.modelVersion,
            },
            current: {
              artifactId: current.artifactId,
              modelVersion: current.modelVersion,
            },
          },
        },
      ]);
      const published = yield* Schema.encodeEffect(
        Schema.fromJsonString(Schema.Unknown)
      )({ audit, runs: [...runs.values()] });
      expect(published).not.toMatch(
        /synthetic-(?:office|budget|private|reply|shadow)/u
      );
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect("does not store actor PII in the reconciliation audit", () =>
  Effect.gen(function* testAuditPrivacy() {
    const { ref, service } = yield* makeInMemoryReconciliationStateStore;
    yield* runEmailReconciliation({
      ...liveConfig,
      actor: "actor@example.test",
      runId: "audit-privacy",
    }).pipe(Effect.provideService(ReconciliationStateStore, service));
    const { audit } = yield* Ref.get(ref);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actor).toBe("operator");
  }).pipe(Effect.provide(reconciliationLayers))
);

for (const runId of [
  "subject= synthetic fixture",
  "Ｓｕｂｊｅｃｔ： synthetic fixture",
  "logsubject: synthetic fixture",
  "=?UTF-8?Q?synthetic_fixture?=",
  "synthetic fixture with no header",
  "sender.example.test",
  "message ID 18c81bdbc123abcd",
  "message ID 18c81bdbc123abcd0",
  "subject: upcoming private appointment",
  "From: synthetic sender",
  "To: fixture recipient",
  "Cc: fixture copy",
  "Bcc: fixture copy",
  "Snippet: synthetic excerpt",
  "Body: fixture content",
  "A.b.0",
  ['{"alg":"HS256"}', '{"sub":"fixture"}', "synthetic-signature"]
    .map((segment) => Buffer.from(segment).toString("base64url"))
    .join("."),
]) {
  it.effect(`rejects private text in the aggregate run ID: ${runId}`, () =>
    Effect.gen(function* testPrivateRunId() {
      const safe = yield* runEmailReconciliation({
        ...liveConfig,
        mode: "dry-run",
        runId: "safe-run",
      });
      if (safe.aggregate === null) {
        throw new Error("Expected a dry-run aggregate");
      }
      const result = yield* Effect.result(
        assertSanitizedAggregate({ ...safe.aggregate, runId })
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "AggregateSanitizationError", field: "runId" },
      });
    }).pipe(Effect.provide(reconciliationLayers))
  );
}

it.effect("allows dotted release versions in sanitized aggregate fields", () =>
  Effect.gen(function* allowRelease() {
    const result = yield* runEmailReconciliation({
      ...liveConfig,
      mode: "dry-run",
      runId: "release.v1.2",
    });
    expect(result.aggregate?.runId).toBe("release.v1.2");
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect("does not publish a live run with an invalid public ID", () =>
  Effect.gen(function* rejectedPublication() {
    const { ref, service } = yield* makeInMemoryReconciliationStateStore;
    const result = yield* Effect.result(
      runEmailReconciliation({
        ...liveConfig,
        runId: "subject= synthetic fixture",
      }).pipe(Effect.provideService(ReconciliationStateStore, service))
    );
    expect(result._tag).toBe("Failure");
    const state = yield* Ref.get(ref);
    expect(state.runs.size).toBe(0);
    expect(state.audit).toEqual([]);
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "guards mail fields across positions, punctuation and nested aggregate data",
  () =>
    Effect.gen(function* sanitizationClass() {
      const { aggregate } = yield* runEmailReconciliation({
        ...liveConfig,
        mode: "dry-run",
      });
      if (aggregate === null) {
        throw new Error("No aggregate");
      }
      const lineage = {
        artifactId: "fixture-a",
        createdAt: now,
        datasetDigest: `sha256:${"a".repeat(64)}`,
        gitSha: "b".repeat(40),
        modelVersion: "v2.0.1-rc.1",
        parentArtifactId: null,
        registryNamespace: "personal-models/email-classifier",
        specDigest: `sha256:${"c".repeat(64)}`,
        stage: "shadow",
        stageStartedAt: now,
      } as const;
      const failures = [];
      for (const marker of [
        "subject:",
        "FROM :",
        "to:",
        "cc:",
        "bcc:",
        "reply-to:",
        "snippet:",
        "body:",
        "message-id:",
        "in-reply-to:",
        "references:",
        "delivered-to:",
        "return-path:",
        "x-mailer:",
        "date:",
        "Content-Type:",
        "List-Unsubscribe:",
        "subject=",
        "Ｓｕｂｊｅｃｔ：",
        "logsubject:",
        "=?UTF-8?Q?synthetic_fixture?=",
        "headerless",
      ]) {
        for (const prefix of [
          "",
          "fixture log ",
          "meta(",
          "meta\n\t",
          "meta_",
          "meta-",
        ]) {
          const content = `${prefix}${marker} synthetic fixture`;
          for (const record of [
            { ...aggregate, runId: content },
            { ...aggregate, currentVersion: content },
            { ...aggregate, sourceId: content },
            {
              ...aggregate,
              frozenGates: [
                {
                  count: 0,
                  interval: null,
                  kind: "frozen" as const,
                  metric: content,
                  minLowerBound: 0,
                  minSamples: 0,
                  status: "insufficient" as const,
                },
              ],
            },
            {
              ...aggregate,
              lineage: {
                ...aggregate.lineage,
                candidate: { ...lineage, artifactId: content },
              },
            },
            {
              ...aggregate,
              lineage: {
                ...aggregate.lineage,
                candidate: { ...lineage, modelVersion: content },
              },
            },
          ]) {
            const result = yield* Effect.result(
              assertSanitizedAggregate(record)
            );
            if (result._tag === "Success") {
              failures.push(content);
            }
          }
          const audit = yield* Effect.result(
            sanitizeAggregateAuditEntry({
              actor: "operator",
              at: now,
              id: `audit-${"a".repeat(64)}`,
              mode: "live",
              runId: "fixture-a",
              sourceId: validProvenance.sourceId,
              sourceScope: "dedicated-personal",
              status: "succeeded",
              summary: content,
              taskId: "email-classifier",
            })
          );
          if (audit._tag === "Success") {
            failures.push(content);
          }
        }
      }
      expect(failures).toEqual([]);
      const legitimate = yield* assertSanitizedAggregate({
        ...aggregate,
        candidateVersion: "model-2026.12.30",
        currentVersion: "release.v1.2",
        lineage: { ...aggregate.lineage, candidate: lineage },
      });
      expect(legitimate.lineage.candidate).toEqual(lineage);
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect("accepts build metadata and typed artifact identifiers", () =>
  Effect.gen(function* acceptedMetadata() {
    const { aggregate } = yield* runEmailReconciliation({
      ...liveConfig,
      mode: "dry-run",
    });
    if (aggregate === null) {
      throw new Error("No aggregate");
    }
    yield* assertSanitizedAggregate({
      ...aggregate,
      currentVersion: "v1.2.3+build.7",
    });
    yield* assertSanitizedAggregate({
      ...aggregate,
      lineage: {
        ...aggregate.lineage,
        current: {
          artifactId: "sha-0123456789abcdef",
          createdAt: now,
          datasetDigest: `sha256:${"a".repeat(64)}`,
          gitSha: "b".repeat(40),
          modelVersion: "v1.2.3",
          parentArtifactId: null,
          registryNamespace: "personal-models/email-classifier",
          specDigest: `sha256:${"c".repeat(64)}`,
          stage: "shadow",
          stageStartedAt: now,
        },
      },
    });
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect("preserves legacy outcomes after source-scoped reimport", () =>
  Effect.gen(function* coexistence() {
    const log = fixtureRow.replace("m-archive", "aaa");
    yield* ingestTriageLog(log);
    const store = yield* OutcomeStore;
    const [legacy] = yield* store.listPredictions("email-classifier", {
      from: 0,
      through: now,
    });
    if (legacy === undefined) {
      throw new Error("No legacy prediction");
    }
    yield* store.recordOutcome({
      label: "respond",
      observedAt: now - day,
      predictionId: legacy.id,
    });
    const scoped = yield* runEmailReconciliation({
      ...liveConfig,
      inputJsonl: log,
    });
    expect(scoped.aggregate?.outcomes.confirmedTotal).toBe(0);
    const report = yield* reconcileTriage({
      asOf: now,
      from: 0,
      thresholds: [],
      windowDays: 7,
    });
    expect(report.resolved.map(({ prediction }) => prediction.id)).toContain(
      legacy.id
    );
    yield* ingestTriageLog(log, "another-fixture");
    const copies = yield* store.listPredictions("email-classifier", {
      from: 0,
      through: now,
    });
    expect(copies).toHaveLength(3);
    for (const copy of copies.filter(({ id }) => id !== legacy.id)) {
      yield* store.recordOutcome({
        label: "respond",
        observedAt: now - day,
        predictionId: copy.id,
      });
    }
    const resolvedCopies = yield* reconcileTriage({
      asOf: now,
      from: 0,
      thresholds: [],
      windowDays: 7,
    });
    expect(
      resolvedCopies.resolved.map(({ prediction }) => prediction.id)
    ).toEqual([legacy.id]);
    expect(resolvedCopies.perClass.respond.falseNegative).toBe(1);
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "keeps a pending legacy prediction pending even when a scoped copy resolves",
  () =>
    Effect.gen(function* legacyPending() {
      yield* ingestTriageLog(fixtureRow);
      yield* ingestTriageLog(fixtureRow, "fixture-a");
      const store = yield* OutcomeStore;
      const scoped = (yield* store.listPredictions("email-classifier", {
        from: 0,
        through: now,
      })).find(({ sourceId }) => sourceId === "fixture-a");
      if (scoped === undefined) {
        throw new Error("Missing scoped prediction");
      }
      yield* store.recordOutcome({
        label: "respond",
        observedAt: now - day,
        predictionId: scoped.id,
      });
      const report = yield* reconcileTriage({
        asOf: now,
        from: 0,
        thresholds: [],
        windowDays: 7,
      });
      expect(report.resolved).toEqual([]);
      expect(report.pending).toHaveLength(1);
      expect(report.pending[0]?.sourceId).toBeUndefined();
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "reimports equal-size and longer replacements, but reads only an appended suffix",
  () =>
    Effect.gen(function* replacedLog() {
      const rows = (...ids: string[]) =>
        ids.map((id) => fixtureRow.replace("m-archive", id)).join("\n");
      const run = (inputJsonl: string) =>
        runEmailReconciliation({ ...liveConfig, inputJsonl });
      const first = yield* run(rows("a", "b"));
      const replacement = yield* run(rows("c", "d"));
      const append = yield* run(rows("c", "d", "e"));
      const longer = yield* run(rows("f", "g", "h", "i"));
      expect(
        [first, replacement, append, longer].map((row) => [
          row.importedPredictions,
          row.cursor?.inputLineOffset,
        ])
      ).toEqual([
        [2, 2],
        [2, 2],
        [1, 3],
        [4, 4],
      ]);
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect("rejects malformed configured and fetched initial history IDs", () =>
  Effect.gen(function* badCheckpoint() {
    expect(
      (yield* Effect.result(
        runEmailReconciliation({
          ...liveConfig,
          gmailHistoryId: "oops",
          inputJsonl: sampleJsonl,
          maxBatchSize: 1,
        })
      ))._tag
    ).toBe("Failure");
    expect(
      (yield* Effect.result(
        runEmailReconciliation(liveConfig, {
          getLatestGmailHistoryId: () => Effect.succeed("oops"),
        })
      ))._tag
    ).toBe("Failure");
    const cli = yield* Effect.result(
      fixtureCli(["--dry-run"]).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({ GMAIL_START_HISTORY_ID: "oops" })
          )
        )
      )
    );
    expect(cli).toMatchObject({
      _tag: "Failure",
      failure: { code: "invalid-config" },
    });
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "keeps publications ordered across cursors for one source after clock rollback",
  () =>
    Effect.gen(function* crossCursorOrder() {
      const { ref, service } = yield* makeInMemoryReconciliationStateStore;
      const implicitCutoff = {
        mode: liveConfig.mode,
        optIn: liveConfig.optIn,
        sourceProvenance: liveConfig.sourceProvenance,
      };
      yield* TestClock.setTime(now);
      const first = yield* runEmailReconciliation({
        ...implicitCutoff,
        cursorKey: "first",
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      yield* TestClock.setTime(now - 500);
      const second = yield* runEmailReconciliation({
        ...implicitCutoff,
        cursorKey: "second",
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      yield* runEmailReconciliation({
        ...liveConfig,
        cursorKey: "first",
        runId: "z-fixture",
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      const latest = yield* runEmailReconciliation({
        ...liveConfig,
        cursorKey: "second",
        runId: "a-fixture",
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      const next = yield* runEmailReconciliation({
        ...liveConfig,
        cursorKey: "first",
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      const state = yield* Ref.get(ref);
      const reader = yield* makeInMemoryAggregateReadStore({
        audit: state.audit,
        auditCountsByRun: state.auditCountsByRun,
        runs: [...state.runs.values()],
      });
      expect(first.aggregate?.completedAt).toBe(now);
      expect(second.aggregate?.completedAt).toBe(now - 500);
      const snapshot = yield* reader.service.readSnapshot();
      expect(snapshot.runs.map(({ runId }) => runId)).toEqual([
        next.runId,
        latest.runId,
        "z-fixture",
        second.runId,
        first.runId,
      ]);
    }).pipe(Effect.provide(reconciliationLayers))
);

for (const maxPages of [1, 5]) {
  it.effect(
    `retains the Gmail cursor on incomplete pagination (limit ${maxPages})`,
    () =>
      Effect.gen(function* testIncompleteCheckpoint() {
        const first = yield* runEmailReconciliation({
          ...liveConfig,
          gmailHistoryId: "100",
          runId: "seed",
        });
        expect(first.cursor?.gmailHistoryId).toBe("100");
        const adapter = yield* makeGmailInboxHistory({
          coverage: { coveredFrom: now - 30 * day, coveredThrough: now },
          maxPages,
          sourceProvenance: validProvenance,
          startHistoryId: "100",
        });
        const result = yield* runEmailReconciliation(
          { ...liveConfig, inputJsonl: sampleJsonl, runId: "incomplete" },
          { getLatestGmailHistoryId: adapter.latestHistoryId }
        ).pipe(Effect.provideService(InboxHistory, adapter.service));
        const stateStore = yield* ReconciliationStateStore;
        const saved = yield* stateStore.getCursor(
          "email-classifier",
          defaultCursorKey()
        );
        expect(result.aggregate?.outcomes.confirmedTotal).toBe(0);
        expect(saved?.gmailHistoryId).toBe("100");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            reconciliationLayers,
            Layer.succeed(ReadOnlyMailTransport, {
              getMessageMetadata: () => Effect.succeed(null),
              getProfile: () => Effect.succeed({ historyId: "102" }),
              getThread: () => Effect.succeed(null),
              listHistory: () =>
                Effect.succeed({
                  history: [],
                  historyId: "102",
                  nextPageToken: "repeat",
                }),
            })
          )
        )
      )
  );
}

it.effect("rejects a superseded worker's checkpoint", () =>
  Effect.gen(function* testLeaseFencing() {
    const paused = yield* Deferred.make<null>();
    const resume = yield* Deferred.make<null>();
    yield* TestClock.setTime(now);
    const older = yield* runEmailReconciliation(
      {
        ...liveConfig,
        inputJsonl: sampleJsonl,
        lockTtlMs: 1000,
        maxBatchSize: 1,
        runId: "older",
      },
      {
        getLatestGmailHistoryId: () =>
          Deferred.succeed(paused, null).pipe(
            Effect.andThen(Deferred.await(resume))
          ),
      }
    ).pipe(Effect.result, Effect.forkChild);
    yield* Deferred.await(paused);
    yield* TestClock.adjust(1000);
    const newer = yield* runEmailReconciliation({
      ...liveConfig,
      asOf: now + 1000,
      inputJsonl: sampleJsonl,
      lockTtlMs: 1000,
      maxBatchSize: 2,
      runId: "newer",
    });
    expect(newer.cursor?.inputLineOffset).toBe(2);
    yield* Deferred.succeed(resume, null);
    const oldResult = yield* Fiber.join(older);
    const stateStore = yield* ReconciliationStateStore;
    const saved = yield* stateStore.getCursor(
      "email-classifier",
      defaultCursorKey()
    );
    expect([saved?.inputLineOffset, saved?.lastRunId]).toEqual([2, "newer"]);
    expect(oldResult).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "ReconciliationCheckpointError" },
    });
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "does not persist an outcome observed by a superseded lease owner",
  () =>
    Effect.gen(function* fencedOutcomes() {
      const paused = yield* Deferred.make<null>();
      const resume = yield* Deferred.make<null>();
      yield* TestClock.setTime(now);
      const older = yield* runEmailReconciliation({
        ...liveConfig,
        inputJsonl: sampleJsonl,
        lockTtlMs: 1000,
        maxBatchSize: 1,
        runId: "older-outcome",
      }).pipe(
        Effect.provideService(InboxHistory, {
          observe: (_, window) =>
            Deferred.succeed(paused, null).pipe(
              Effect.andThen(Deferred.await(resume)),
              Effect.as({
                asOf: window.through,
                events: [{ kind: "reply", at: window.through }],
                initialInInbox: true,
                initialRead: false,
              })
            ),
        }),
        Effect.result,
        Effect.forkChild
      );
      yield* Deferred.await(paused);
      yield* TestClock.adjust(1000);
      const newer = yield* runEmailReconciliation({
        ...liveConfig,
        runId: "newer-outcome",
      });
      expect(newer.aggregate?.outcomes.confirmedTotal).toBe(0);
      yield* Deferred.succeed(resume, null);
      expect(yield* Fiber.join(older)).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "ReconciliationCheckpointError" },
      });
      const store = yield* OutcomeStore;
      expect(
        yield* store.listOutcomes(
          "email-classifier",
          { from: 0, through: now },
          now
        )
      ).toEqual([]);
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect("applies a message correction only to the issuing source", () =>
  Effect.gen(function* testCorrectionIsolation() {
    const stateStore = yield* ReconciliationStateStore;
    yield* stateStore.recordCorrection({
      actor: "operator",
      consumedAt: null,
      consumedRunId: null,
      correctLabel: "respond",
      correctedAt: now - day,
      id: "correction",
      idempotencyKey: "correction",
      messageId: "m-archive",
      predictionId: null,
      reason: "",
      source: "console-feedback",
      sourceId: "fixture-a",
      taskId: "email-classifier",
    });
    const other = yield* runEmailReconciliation({
      ...liveConfig,
      inputJsonl: sampleJsonl,
      runId: "other",
      sourceProvenance: { ...validProvenance, sourceId: "fixture-b" },
    });
    expect(other.aggregate?.outcomes.confirmedFromManualCorrection).toBe(0);
    const issuing = yield* runEmailReconciliation({
      ...liveConfig,
      inputJsonl: sampleJsonl,
      runId: "issuing",
      sourceProvenance: { ...validProvenance, sourceId: "fixture-a" },
    });
    expect(issuing.aggregate?.outcomes.confirmedFromManualCorrection).toBe(1);
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect("imports identical predictions independently for each source", () =>
  Effect.gen(function* testPredictionIsolation() {
    const results = yield* Effect.forEach(
      ["fixture-a", "fixture-b"],
      (sourceId) =>
        runEmailReconciliation({
          ...liveConfig,
          inputJsonl: sampleJsonl,
          maxBatchSize: 1,
          runId: "source-isolation",
          sourceProvenance: { ...validProvenance, sourceId },
        })
    );
    expect(
      results.flatMap((r) => [
        r.importedPredictions,
        r.aggregate?.coverage.eligiblePredictions,
      ])
    ).toEqual([1, 1, 1, 1]);
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect("does not let a custom cursor or lock key alias another source", () =>
  Effect.gen(function* testKeyIsolation() {
    const stateStore = yield* ReconciliationStateStore;
    const customKey = "fixture-a:fixture-b:custom";
    expect(scopeKeyForSource("c", "fixture-a:b")).not.toBe(
      scopeKeyForSource("b:c", "fixture-a")
    );
    yield* TestClock.setTime(now);
    expect(
      yield* stateStore.acquireLock(
        scopeKeyForSource(customKey, "fixture-a"),
        "worker-a",
        now,
        60_000
      )
    ).toBe(true);
    const other = yield* runEmailReconciliation({
      ...liveConfig,
      cursorKey: customKey,
      lockKey: customKey,
      runId: "worker-b",
      sourceProvenance: { ...validProvenance, sourceId: "fixture-b" },
    });
    expect(other.status).toBe("succeeded");
    expect(
      yield* stateStore.getCursor(
        "email-classifier",
        scopeKeyForSource(customKey, "fixture-a")
      )
    ).toBeNull();
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "rejects a checkpoint when the guarded SQL upsert writes no row",
  () => {
    const fake = fakePostgres(({ text: query }) => {
      expect(query).toContain("owner_run_id =");
      expect(query).toContain("FOR UPDATE");
      expect(query).toContain("expires_at >");
      expect(query).toContain(
        "model_reconciliation_cursors.input_line_offset ="
      );
      expect(query).toContain("EXCLUDED.input_line_offset >=");
      expect(query).toContain("EXCLUDED.gmail_history_id::numeric >=");
      expect(query.split("ON CONFLICT")[0]).toContain("~ '^[1-9][0-9]*$'");
      expect(query).toContain("(EXCLUDED.last_predicted_at,");
      return { _tag: "rows", columns: [], rows: [] };
    });
    return Effect.gen(function* testSqlCheckpointGuard() {
      const stateStore = yield* ReconciliationStateStore;
      const result = yield* Effect.result(
        stateStore.saveCursor(
          {
            cursorKey: defaultCursorKey(),
            gmailHistoryId: null,
            inputLineOffset: 0,
            lastPredictedAt: 0,
            lastPredictionId: "",
            lastRunId: "newer",
            taskId: "email-classifier",
            updatedAt: now,
          },
          { expectedCursor: null, lockKey: "lock", lockOwner: "owner" }
        )
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "ReconciliationCheckpointError" },
      });
    }).pipe(
      Effect.provide(
        PostgresReconciliationStateStore.pipe(Layer.provide(fakeLayer(fake)))
      )
    );
  }
);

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
        yield* stateStore.getCursor("email-classifier", defaultCursorKey())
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
      yield* TestClock.setTime(now);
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
          sourceId: validProvenance.sourceId,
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
          sourceId: validProvenance.sourceId,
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
      const lockKey = scopeKeyForSource(
        "email-classifier:reconcile",
        validProvenance.sourceId
      );
      yield* TestClock.setTime(now);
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

it.effect("reads audits in publication order after clock rollback", () =>
  Effect.gen(function* auditPublicationOrder() {
    const { ref, service } = yield* makeInMemoryReconciliationStateStore;
    const lockKey = scopeKeyForSource(
      "email-classifier:reconcile",
      validProvenance.sourceId
    );
    const run = (runId: string) =>
      runEmailReconciliation({
        mode: "live",
        optIn: true,
        runId,
        sourceProvenance: validProvenance,
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
    const auditStatuses = (freshness: "stale" | "fresh") =>
      Effect.gen(function* readAuditStatuses() {
        const { audit, auditCountsByRun, runs } = yield* Ref.get(ref);
        const reader = yield* makeInMemoryAggregateReadStore({
          audit,
          auditCountsByRun,
          runs: [...runs.values()],
        });
        const snapshot = yield* reader.service.readSnapshot({
          now: now + 10_000,
        });
        const entries = yield* reader.service.listAudit();
        expect(snapshot.audit).toEqual(entries);
        expect(snapshot.freshness.lastAttemptedRunAt).toBe(entries[0]?.at);
        expect(snapshot.freshness.status).toBe(freshness);
        return entries.map(({ status }) => status);
      });
    yield* TestClock.setTime(now);
    expect(yield* service.acquireLock(lockKey, "holder", now, 60_000)).toBe(
      true
    );
    expect((yield* run("earlier-skip")).status).toBe("skipped-overlap");
    yield* service.releaseLock(lockKey, "holder");
    yield* TestClock.setTime(now - 500);
    expect((yield* run("later-success")).status).toBe("succeeded");
    expect(yield* auditStatuses("stale")).toEqual([
      "succeeded",
      "skipped-overlap",
    ]);
    yield* TestClock.setTime(now - 1000);
    expect(
      yield* service.acquireLock(lockKey, "holder", now - 1000, 60_000)
    ).toBe(true);
    expect((yield* run("latest-skip")).status).toBe("skipped-overlap");
    expect(yield* auditStatuses("stale")).toEqual([
      "skipped-overlap",
      "succeeded",
      "skipped-overlap",
    ]);
    yield* service.releaseLock(lockKey, "holder");
    yield* TestClock.setTime(now);
    expect((yield* run("tied-success")).status).toBe("succeeded");
    expect((yield* auditStatuses("stale"))[0]).toBe("succeeded");
    yield* TestClock.setTime(now + 1);
    expect((yield* run("strictly-later-success")).status).toBe("succeeded");
    expect((yield* auditStatuses("fresh"))[0]).toBe("succeeded");
    yield* TestClock.setTime(now - 1);
    expect(yield* service.acquireLock(lockKey, "holder", now - 1, 60_000)).toBe(
      true
    );
    expect((yield* run("rollback-skip-after-fresh")).status).toBe(
      "skipped-overlap"
    );
    expect((yield* auditStatuses("stale"))[0]).toBe("skipped-overlap");
  }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "does not advance cursor on partial failure and safely resumes on retry",
  () => {
    const history = Layer.succeed(InboxHistory, {
      observe: () => Effect.succeed(null),
    });
    return Effect.gen(function* testPartialFailure() {
      const stateStore = yield* ReconciliationStateStore;
      yield* TestClock.setTime(now);
      expect(
        yield* stateStore.acquireLock("test-lock", "test-owner", now, 1000)
      ).toBe(true);
      const failed = yield* Effect.result(
        stateStore.withCommitBoundary(
          Effect.gen(function* failMidCommit() {
            yield* stateStore.saveCursor(
              {
                cursorKey: defaultCursorKey(),
                gmailHistoryId: "999",
                inputLineOffset: 10,
                lastPredictedAt: now,
                lastPredictionId: "p-10",
                lastRunId: "failed-run",
                taskId: "email-classifier",
                updatedAt: now,
              },
              {
                expectedCursor: null,
                lockKey: "test-lock",
                lockOwner: "test-owner",
              }
            );
            return yield* Effect.fail("simulated-db-failure" as const);
          })
        )
      );
      expect(failed).toMatchObject({
        _tag: "Failure",
        failure: "simulated-db-failure",
      });
      // Cursor must NOT have advanced because commit boundary rolled back.
      expect(
        yield* stateStore.getCursor("email-classifier", defaultCursorKey())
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
      if (query.includes("clock_timestamp()")) {
        return {
          _tag: "rows",
          columns: [{ name: "allowed", typeOid: 16 }],
          rows: [["t"]],
        };
      }
      if (query.includes("FROM model_reconciliation_runs")) {
        const selected = query.includes("mode = 'live'")
          ? sampleRun
          : { ...sampleRun, mode: "dry-run", runId: "newer-dry-run" };
        return {
          _tag: "rows",
          columns: [
            { name: "data" },
            { name: "time_ordered_completed_at" },
            { name: "time_ordered_audit_at" },
            { name: "time_ordered_audit_status" },
            { name: "publication_blocker" },
          ],
          rows: [
            [
              JSON.stringify(selected),
              String(now),
              String(now + 1000),
              "skipped-overlap",
              "skipped-overlap",
            ],
          ],
        };
      }
      if (query.includes("FROM model_reconciliation_audit")) {
        const older = [
          `audit-${"a".repeat(64)}`,
          "pg-run-1",
          "email-classifier",
          "personal-mail-v1",
          "dedicated-personal",
          String(now),
          "live",
          "succeeded",
          "reconciled",
          "email-reconciler",
        ];
        const later = [
          `audit-${"0".repeat(64)}`,
          "overlap",
          "email-classifier",
          "personal-mail-v1",
          "dedicated-personal",
          String(now + 1000),
          "live",
          "skipped-overlap",
          "skipped-overlap",
          "email-reconciler",
        ];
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
          rows: query.includes("model_reconciliation_audit.at DESC, id DESC")
            ? [later, older]
            : [older, later],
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
      expect(snapshot.freshness.status).toBe("stale");
      expect(snapshot.lastCompletedRun?.runId).toBe("pg-run-1");
      expect(snapshot.lastCompletedRun?.lossAvailable).toBe(false);
      expect(snapshot.audit).toHaveLength(2);
      expect(snapshot.audit[0]?.status).toBe("skipped-overlap");
      expect(snapshot.freshness.lastAttemptedRunAt).toBe(now + 1000);
      const queries = fake.queries().map(({ text }) => text);
      const publishLock = queries.findIndex((query) =>
        query.includes("pg_advisory_xact_lock")
      );
      const publishInsert = queries.findIndex((query) =>
        query.includes("INSERT INTO model_reconciliation_runs")
      );
      expect(publishLock).toBeGreaterThan(queries.indexOf("BEGIN"));
      expect(publishInsert).toBeGreaterThan(publishLock);
      expect(queries.indexOf("COMMIT")).toBeGreaterThan(publishInsert);
      expect(
        queries.find((query) =>
          query.includes("FROM model_reconciliation_runs")
        )
      ).toContain("ORDER BY r.published_seq DESC, r.completed_at DESC");
      expect(
        queries.find((query) =>
          query.includes("FROM model_reconciliation_runs")
        )
      ).toContain(
        "b.published_seq > r.published_seq OR b.at >= r.completed_at"
      );
      expect(
        queries.find((query) =>
          query.includes(
            "ORDER BY published_seq DESC, model_reconciliation_audit.at DESC"
          )
        )
      ).toContain(
        "ORDER BY published_seq DESC, model_reconciliation_audit.at DESC, id DESC"
      );

      const [auditEntry] = snapshot.audit;
      expect(auditEntry).toBeDefined();
      if (auditEntry !== undefined) {
        expect(yield* stateStore.appendAudit(auditEntry)).toBe(true);
      }
      const auditQueries = fake
        .queries()
        .slice(queries.length)
        .map(({ text }) => text);
      const auditLock = auditQueries.indexOf(queries[publishLock] ?? "");
      const auditInsert = auditQueries.findIndex((query) =>
        query.includes("INSERT INTO model_reconciliation_audit")
      );
      expect(auditLock).toBeGreaterThan(auditQueries.indexOf("BEGIN"));
      expect(auditInsert).toBeGreaterThan(auditLock);
      expect(auditQueries.indexOf("COMMIT")).toBeGreaterThan(auditInsert);

      expect(
        (yield* readStore.readSnapshot({ now: now - 1 })).freshness.status
      ).toBe("stale");

      const memory = yield* makeInMemoryAggregateReadStore({
        auditCountsByRun: new Map(),
        runs: [
          sampleRun,
          { ...sampleRun, mode: "dry-run", runId: "newer-dry-run" },
        ],
        audit: snapshot.audit.map((entry) => ({ ...entry, mode: "dry-run" })),
      });
      expect((yield* memory.service.readLatestRun())?.runId).toBe("pg-run-1");
      const memorySnapshot = yield* memory.service.readSnapshot({
        now: now - 1,
      });
      expect(memorySnapshot.lastCompletedRun?.runId).toBe("pg-run-1");
      expect(memorySnapshot.freshness.status).toBe("stale");
      expect(memorySnapshot.audit).toEqual([]);
      expect(yield* memory.service.listAudit()).toEqual([]);

      const afterFuture = yield* makeInMemoryAggregateReadStore({
        audit: [],
        auditCountsByRun: new Map(),
        runs: [
          { ...sampleRun, runId: "future", completedAt: now + 1000 },
          sampleRun,
        ],
      });
      const blocked = yield* afterFuture.service.readSnapshot({ now });
      expect(blocked.lastCompletedRun?.runId).toBe("pg-run-1");
      expect(blocked.freshness.status).toBe("stale");
      expect(
        (yield* afterFuture.service.readSnapshot({ now: now + 1000 })).freshness
          .status
      ).toBe("fresh");

      expect(
        (yield* Effect.result(
          readStore.readSnapshot({ sourceId: "subject= synthetic fixture" })
        ))._tag
      ).toBe("Failure");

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
      expect(
        migrationSql.match(
          /published_seq bigint NOT NULL DEFAULT nextval\('model_reconciliation_runs_published_seq'\)/gu
        )
      ).toHaveLength(2);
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
      expect(rolesSql).toContain(
        "GRANT USAGE ON SEQUENCE model_reconciliation_runs_published_seq TO model_factory_reconciler"
      );
      expect(rolesSql).toContain("model_factory_console_reader");
      expect(rolesSql).not.toContain("PASSWORD '");
      expect(rolesSql).not.toContain("ALL TABLES IN SCHEMA");
    })
);

describe("reconciliation migration replay", () => {
  const migration = readFileSync(
    new URL(
      "../migrations/002_model_factory_email_reconciliation.sql",
      import.meta.url
    ),
    "utf-8"
  );

  it("rejects unmarked or changed definitions before creating objects", () => {
    const guard = migration.indexOf("IF manifest <> '{}'::jsonb THEN");
    const create = migration.indexOf(
      "CREATE TABLE model_reconciliation_cursors"
    );
    expect(guard).toBeGreaterThan(-1);
    expect(create).toBeGreaterThan(guard);
    expect(migration.slice(guard, create)).toContain(
      "definitions differ for %"
    );
    expect(migration.slice(guard, create)).toContain("RETURN;");
    expect(migration).not.toContain(":= nextval");
    expect(migration).not.toMatch(
      /UPDATE model_reconciliation_(?:runs|audit)/u
    );
  });

  it("gates replay refusal on a comparison against the installed manifest", () => {
    expect(migration).toMatch(
      /IF manifest IS DISTINCT FROM expected THEN[^;]+;\s+RAISE EXCEPTION 'Incompatible reconciliation schema: definitions differ for %'/u
    );
  });

  it("includes all non-internal reconciliation triggers in replay drift detection", () => {
    expect(migration).toMatch(
      /jsonb_build_object\('triggers', jsonb_object_agg\(t\.tgname,\s+jsonb_build_array\(pg_get_triggerdef\(t\.oid\), t\.tgenabled\)\)\)\s+FROM pg_trigger t WHERE t\.tgrelid = c\.oid AND NOT t\.tgisinternal\s+HAVING count\(\*\) > 0\s*\)/u
    );
  });
});

it.effect(
  "resets inputLineOffset cleanly when a shorter rotated log replaces the input",
  () =>
    Effect.gen(function* testLogRotationReset() {
      const first = yield* runEmailReconciliation({
        asOf: now,
        horizonDays: 7,
        inputJsonl: sampleJsonl,
        mode: "live",
        optIn: true,
        runId: "rotate-initial",
        sourceProvenance: validProvenance,
      });
      expect(first.status).toBe("succeeded");
      expect(first.cursor?.inputLineOffset).toBe(4);

      const rotatedJsonl = Schema.encodeSync(
        Schema.fromJsonString(Schema.Unknown)
      )({
        confidence: 0.9,
        from: "sender@example.test",
        message_id: "m-rotated-1",
        model_version: "neural-v1",
        p_respond: 0.05,
        predicted: "archive",
        subject: "Rotated Subject",
        ts: new Date(now - 9 * day).toISOString(),
      });
      const afterRotate = yield* runEmailReconciliation({
        asOf: now,
        horizonDays: 7,
        inputJsonl: rotatedJsonl,
        mode: "live",
        optIn: true,
        runId: "rotate-after",
        sourceProvenance: validProvenance,
      });
      expect(afterRotate.status).toBe("succeeded");
      expect(afterRotate.importedPredictions).toBe(1);
      expect(afterRotate.cursor?.inputLineOffset).toBe(1);
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "leaves predictions with newer outcomes pending on earlier-cutoff historical runs",
  () =>
    Effect.gen(function* testHistoricalEarlierCutoff() {
      const historyLayer = Layer.succeed(InboxHistory, {
        observe: (prediction, window) =>
          Effect.succeed({
            asOf: window.through,
            events: [
              { at: prediction.predictedAt + hourMs, kind: "reply" as const },
            ],
            initialInInbox: true,
            initialRead: false,
          }),
      });
      const initial = yield* runEmailReconciliation({
        asOf: now,
        horizonDays: 7,
        inputJsonl: sampleJsonl,
        mode: "live",
        optIn: true,
        runId: "hist-later",
        sourceProvenance: validProvenance,
      }).pipe(Effect.provide(historyLayer));
      expect(initial.status).toBe("succeeded");
      expect(initial.aggregate?.outcomes.confirmedFromHistory).toBe(3);

      // Re-run historically at an earlier cutoff (now - 5d) with a shorter horizon (3d):
      // the predictions at now - 10d already have persisted outcomes observed at now - 3d
      // (after the earlier cutoff). The run must commit cleanly and leave them pending
      // instead of colliding in recordOutcomesInCommit.
      const historical = yield* runEmailReconciliation({
        asOf: now - 5 * day,
        horizonDays: 3,
        mode: "live",
        optIn: true,
        runId: "hist-earlier",
        sourceProvenance: validProvenance,
      }).pipe(Effect.provide(historyLayer));
      expect(historical.status).toBe("succeeded");
      expect(historical.aggregate?.outcomes.confirmedFromHistory).toBe(0);
      expect(historical.aggregate?.coverage.pendingCount).toBe(3);
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "repairs a malformed nonnumeric Gmail history checkpoint with a valid numeric ID",
  () =>
    Effect.gen(function* testMalformedGmailCheckpointRecovery() {
      const { ref, service } = yield* makeInMemoryReconciliationStateStore;
      const cursorKey = scopeKeyForSource(
        "email-classifier:default",
        validProvenance.sourceId
      );
      // Seed a legacy/corrupted nonnumeric Gmail checkpoint.
      yield* Ref.update(ref, (state) => ({
        ...state,
        cursors: new Map(state.cursors).set(`email-classifier:${cursorKey}`, {
          cursorKey,
          gmailHistoryId: "malformed-cursor",
          inputLineOffset: 0,
          lastPredictedAt: 0,
          lastPredictionId: "",
          lastRunId: "seed-corrupt",
          taskId: "email-classifier",
          updatedAt: now - day,
        }),
      }));

      const repaired = yield* runEmailReconciliation({
        asOf: now,
        gmailHistoryId: "105",
        horizonDays: 7,
        mode: "live",
        optIn: true,
        runId: "repair-gmail-cursor",
        sourceProvenance: validProvenance,
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      expect(repaired.status).toBe("succeeded");
      expect(repaired.cursor?.gmailHistoryId).toBe("105");

      // A valid numeric checkpoint must not advance to a higher configured seed
      // when live observations are deferred across batches.
      yield* runEmailReconciliation({
        asOf: now,
        horizonDays: 7,
        inputJsonl: sampleJsonl,
        mode: "live",
        optIn: true,
        runId: "seed-deferred-gmail",
        sourceProvenance: validProvenance,
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      const deferred = yield* runEmailReconciliation({
        asOf: now,
        gmailHistoryId: "200",
        horizonDays: 7,
        maxBatchSize: 1,
        mode: "live",
        optIn: true,
        runId: "deferred-gmail-batch",
        sourceProvenance: validProvenance,
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      expect(deferred.status).toBe("succeeded");
      expect(deferred.cursor?.gmailHistoryId).toBe("105");
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "generates Console PublicId-compatible default run IDs after lexicographically higher explicit run IDs",
  () =>
    Effect.gen(function* testPublicIdCompatibleRunId() {
      const first = yield* runEmailReconciliation({
        asOf: now,
        cursorKey: "cursor-a",
        horizonDays: 7,
        mode: "live",
        optIn: true,
        runId: "z".repeat(128),
        sourceProvenance: validProvenance,
      });
      expect(first.status).toBe("succeeded");

      const second = yield* runEmailReconciliation({
        asOf: now,
        cursorKey: "cursor-b",
        horizonDays: 7,
        mode: "live",
        optIn: true,
        sourceProvenance: validProvenance,
      });
      expect(second.status).toBe("succeeded");
      expect(/^[\w][\w.-]{0,127}$/u.test(second.runId)).toBe(true);
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "ranks a previously paused run by when it publishes across distinct locks",
  () =>
    Effect.gen(function* distinctLocks() {
      const { ref, service } = yield* makeInMemoryReconciliationStateStore;
      const paused = yield* Deferred.make<null>();
      const resume = yield* Deferred.make<null>();
      const pausedRun = yield* runEmailReconciliation(
        {
          ...liveConfig,
          asOf: now - 1,
          cursorKey: "paused-cursor",
          lockKey: "paused-lock",
        },
        {
          getLatestGmailHistoryId: () =>
            Deferred.succeed(paused, null).pipe(
              Effect.andThen(Deferred.await(resume))
            ),
        }
      ).pipe(
        Effect.provideService(ReconciliationStateStore, service),
        Effect.forkChild
      );
      yield* Deferred.await(paused);
      const earlier = yield* runEmailReconciliation({
        ...liveConfig,
        cursorKey: "other-cursor",
        lockKey: "other-lock",
        runId: "z".repeat(128),
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      yield* Deferred.succeed(resume, null);
      const later = yield* Fiber.join(pausedRun);
      const state = yield* Ref.get(ref);
      const reader = yield* makeInMemoryAggregateReadStore({
        audit: state.audit,
        auditCountsByRun: state.auditCountsByRun,
        runs: [...state.runs.values()],
      });
      const snapshot = yield* reader.service.readSnapshot();
      expect(snapshot.runs.map(({ runId }) => runId)).toEqual([
        later.runId,
        earlier.runId,
      ]);
    }).pipe(Effect.provide(reconciliationLayers))
);

it.effect(
  "allows explicit --gmail-history-id to override an invalid GMAIL_START_HISTORY_ID env var",
  () =>
    Effect.gen(function* testCliGmailOverride() {
      const code = yield* runCli([
        "--dry-run",
        "--gmail-history-id",
        "105",
        "--run-id",
        "cli-override-1",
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
      ]).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({ GMAIL_START_HISTORY_ID: "bad-env" })
            )
          )
        )
      );
      expect(code).toBe(0);
    })
);

it.effect(
  "returns the later historical publication without treating its cutoff as fresh",
  () =>
    Effect.gen(function* testBackfillDoesNotHideFreshRun() {
      const { ref, service } = yield* makeInMemoryReconciliationStateStore;
      const fresh = yield* runEmailReconciliation({
        ...liveConfig,
        asOf: now,
        runId: "fresh-live-run",
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      expect(fresh.status).toBe("succeeded");

      const backfill = yield* runEmailReconciliation({
        ...liveConfig,
        asOf: now - 72 * 3_600_000,
        runId: "historical-backfill-run",
      }).pipe(Effect.provideService(ReconciliationStateStore, service));
      expect(backfill.status).toBe("succeeded");

      const state = yield* Ref.get(ref);
      const reader = yield* makeInMemoryAggregateReadStore({
        audit: state.audit,
        auditCountsByRun: state.auditCountsByRun,
        runs: [...state.runs.values()],
      });
      const latest = yield* reader.service.readLatestRun(
        validProvenance.sourceId
      );
      expect(latest?.runId).toBe("historical-backfill-run");
      const snapshot = yield* reader.service.readSnapshot({
        now,
        sourceId: validProvenance.sourceId,
      });
      expect(snapshot.lastCompletedRun?.runId).toBe("historical-backfill-run");
      expect(snapshot.freshness.status).toBe("stale");
    }).pipe(Effect.provide(reconciliationLayers))
);
