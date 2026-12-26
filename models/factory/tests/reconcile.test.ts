import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { expect } from "vitest";

import { hourMs } from "../src/eval.ts";
import {
  InboxHistory,
  InboxHistoryError,
  deriveTriageLabel,
  ingestTriageLog,
  newestTriagePredictions,
  reconcileTriage,
  respondRecallSamples,
  triageDrift,
} from "../src/reconcile.ts";
import type { InboxObservation } from "../src/reconcile.ts";
import type { Prediction } from "../src/records.ts";
import { InMemoryOutcomeStore, OutcomeStore } from "../src/store.ts";

const day = hourMs * 24;
const range = { from: day, through: day * 3 };
const observation: InboxObservation = {
  asOf: range.through,
  initialInInbox: true,
  initialRead: false,
  events: [],
};

it("requires coverage through the cutoff, prioritizes replies, and excludes automation and late events", () => {
  expect(deriveTriageLabel(range, null)).toBeNull();
  expect(
    deriveTriageLabel(range, { ...observation, asOf: range.through - 1 })
  ).toBeNull();
  expect(deriveTriageLabel(range, observation)).toBeNull();
  const archive = { at: day * 2, kind: "archive", actor: "human" } as const;
  expect(deriveTriageLabel(range, { ...observation, events: [archive] })).toBe(
    "archive"
  );
  expect(
    deriveTriageLabel(range, {
      ...observation,
      events: [{ ...archive, actor: "automation" }],
    })
  ).toBeNull();
  expect(
    deriveTriageLabel(range, {
      ...observation,
      events: [{ ...archive, actor: "unknown" }],
    })
  ).toBeNull();
  expect(
    deriveTriageLabel(range, {
      ...observation,
      events: [
        { at: day, kind: "reply" },
        archive,
        { at: range.through + 1, kind: "reply" },
      ],
    })
  ).toBe("archive");
  expect(
    deriveTriageLabel(range, {
      ...observation,
      events: [archive, { at: range.through, kind: "reply" }],
    })
  ).toBe("respond");
  expect(
    deriveTriageLabel(range, {
      ...observation,
      events: [
        archive,
        { at: range.through, kind: "restore-inbox" },
        { at: range.through, kind: "read" },
      ],
    })
  ).toBe("mark-read");
});

const prediction = (
  id: string,
  predicted: string,
  respondScore: number | null,
  messageId = id
): Prediction => ({
  id,
  taskId: "email-classifier",
  messageId,
  senderDomain: "example.net",
  artifactId: null,
  modelVersion: "v1",
  predictedAt: day,
  predicted,
  respondScore,
});

it("keeps the newest prediction per artifact and preserves cross-artifact baseline pairs", () => {
  const previous = prediction("previous", "archive", 0.2, "shared-message");
  const candidate = {
    ...previous,
    artifactId: "candidate",
    id: "candidate-new",
    predictedAt: day + 2,
  };
  const incumbent = {
    ...previous,
    artifactId: "incumbent",
    id: "incumbent-new",
    predictedAt: day + 1,
  };
  const latestUnlinked = {
    ...previous,
    id: "unlinked-new",
    predictedAt: day + 3,
  };

  expect(
    newestTriagePredictions([
      candidate,
      previous,
      incumbent,
      { ...incumbent, id: "incumbent-old", predictedAt: day },
      { ...candidate, id: "candidate-old", predictedAt: day },
      latestUnlinked,
    ])
  ).toEqual([incumbent, candidate, latestUnlinked]);
});

it.effect(
  "reconciles the newest predictions, keeps unresolved records pending, and reports drift and tuning",
  () => {
    const observed: string[] = [];
    const history = Layer.succeed(InboxHistory, {
      observe: ({ id }, window) =>
        Effect.sync((): InboxObservation | null => {
          observed.push(id);
          const base = { ...observation, asOf: window.through };
          if (id === "new" || id === "reply") {
            return { ...base, events: [{ at: day * 2, kind: "reply" }] };
          }
          if (id === "archived") {
            return {
              ...base,
              events: [{ at: day * 2, kind: "archive", actor: "human" }],
            };
          }
          return id === "read"
            ? { ...base, events: [{ at: day * 2, kind: "read" }] }
            : null;
        }),
    });

    return Effect.gen(function* testReconcile() {
      const store = yield* OutcomeStore;
      for (const entry of [
        prediction("old", "respond", 0.99, "thread-a"),
        {
          ...prediction("new", "archive", 0.45, "thread-a"),
          predictedAt: day + 1,
        },
        prediction("reply", "respond", 0.8),
        prediction("archived", "archive", 0.2),
        {
          ...prediction("read", "mark-read", null),
          senderDomain: "example.org",
        },
        prediction("unknown", "archive", null),
        { ...prediction("recent", "archive", null), predictedAt: day * 9 },
        { ...prediction("future", "archive", null), predictedAt: day * 11 },
      ]) {
        yield* store.recordPrediction(entry);
      }

      const options = {
        from: 0,
        asOf: day * 10,
        windowDays: 2,
        thresholds: [0.5, 0.4, 0.5],
      };
      const report = yield* reconcileTriage(options);
      expect(report.resolved).toHaveLength(4);
      expect(report.pending.map(({ id }) => id)).toEqual(["unknown", "recent"]);
      expect(observed).not.toContain("old");
      expect(observed).not.toContain("recent");
      expect(report.perClass.respond).toMatchObject({
        precision: 1,
        recall: 0.5,
        f1: 2 / 3,
      });
      expect(report.perClass.archive).toMatchObject({
        precision: 0.5,
        recall: 1,
        f1: 2 / 3,
      });
      expect(
        report.perSenderDomain["example.org"]?.["mark-read"]
      ).toMatchObject({ precision: 1, recall: 1 });
      expect(report.mispredictions.map(({ prediction: { id } }) => id)).toEqual(
        ["new"]
      );
      expect(report.respondThresholds).toMatchObject([
        { threshold: 0.4, scored: 3, missingScores: 1, recall: 1 },
        { threshold: 0.5, scored: 3, missingScores: 1, recall: 0.5 },
      ]);
      expect(
        respondRecallSamples(report.resolved).map(
          ({ scores }) => scores["respond-recall"]
        )
      ).toEqual([1, 0]);

      observed.length = 0;
      expect(yield* reconcileTriage(options)).toEqual(report);
      expect(observed).toEqual(["unknown"]);
      const empty = yield* reconcileTriage({ ...options, from: day * 10 });
      expect(empty.resolved).toEqual([]);
      expect(empty.perClass.respond.recall).toBeNull();
      expect(empty.respondThresholds[0]?.recall).toBeNull();
      expect(
        (yield* Effect.result(reconcileTriage({ ...options, windowDays: 0 })))
          ._tag
      ).toBe("Failure");
    }).pipe(Effect.provide(Layer.merge(InMemoryOutcomeStore, history)));
  }
);

it.effect(
  "does not persist outcomes when the private history adapter fails",
  () =>
    Effect.gen(function* testHistoryError() {
      const store = yield* OutcomeStore;
      yield* store.recordPrediction(prediction("reply", "archive", 0.1));
      const error = new InboxHistoryError({ message: "history unavailable" });
      const result = yield* Effect.result(
        reconcileTriage({
          from: 0,
          asOf: 4 * day,
          windowDays: 1,
          thresholds: [],
        }).pipe(
          Effect.provideService(InboxHistory, {
            observe: () => Effect.fail(error),
          })
        )
      );
      expect(result).toMatchObject({ _tag: "Failure", failure: error });
      expect(
        yield* store.listOutcomes(
          "email-classifier",
          { from: 0, through: 4 * day },
          4 * day
        )
      ).toEqual([]);
    }).pipe(Effect.provide(InMemoryOutcomeStore))
);

it.effect(
  "ingests scored JSONL idempotently, not automated writeback, and supports offset timestamps",
  () =>
    Effect.gen(function* testIngestion() {
      const row = {
        confidence: 0.91,
        from: "Someone <alice@EXAMPLE.net>",
        message_id: "reply",
        model_version: "v1",
        predicted: "respond",
        ts: "2026-05-01T06:00:00-06:00",
        subject: "private subject",
      };
      const auto = {
        ...row,
        message_id: "archive",
        auto_archive: true,
        predicted: "archive",
      };
      const payload = [row, auto]
        .map((entry) => JSON.stringify(entry))
        .join("\r\n");
      expect(yield* ingestTriageLog(payload)).toBe(1);
      expect(yield* ingestTriageLog(payload)).toBe(0);
      expect((yield* Effect.result(ingestTriageLog("not a log")))._tag).toBe(
        "Failure"
      );
      const store = yield* OutcomeStore;
      const predictedAt = Date.UTC(2026, 4, 1, 12);
      const rows = yield* store.listPredictions("email-classifier", {
        from: predictedAt,
        through: predictedAt,
      });
      expect(rows).toMatchObject([
        {
          messageId: "reply",
          predictedAt,
          respondScore: null,
          senderDomain: "example.net",
        },
      ]);
      expect(rows[0]).not.toHaveProperty("subject");
    }).pipe(Effect.provide(InMemoryOutcomeStore))
);

it.effect("uses only explicit respond probabilities to tune recall", () =>
  Effect.gen(function* testThresholdCoverage() {
    const row = {
      confidence: 0.91,
      from: "alice@example.net",
      model_version: "v1",
      ts: "2026-05-01T12:00:00Z",
    };
    const payload = [
      { ...row, message_id: "legacy-hit", predicted: "respond" },
      { ...row, message_id: "legacy-miss", predicted: "archive" },
      {
        ...row,
        message_id: "scored-hit",
        p_respond: 0.8,
        predicted: "respond",
      },
      {
        ...row,
        message_id: "scored-miss",
        p_respond: 0.2,
        predicted: "archive",
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n");
    expect(yield* ingestTriageLog(payload)).toBe(4);
    const store = yield* OutcomeStore;
    const predictedAt = Date.UTC(2026, 4, 1, 12);
    const rows = yield* store.listPredictions("email-classifier", {
      from: predictedAt,
      through: predictedAt,
    });
    expect(
      rows
        .filter(({ messageId }) => messageId.startsWith("legacy-"))
        .map(({ respondScore }) => respondScore)
    ).toEqual([null, null]);
    const report = triageDrift(
      rows.map((entry) => ({
        actual: "respond",
        observedAt: predictedAt + day,
        prediction: entry,
      })),
      [0.5]
    );
    expect(report.respondThresholds).toMatchObject([
      { missingScores: 2, recall: 0.5, scored: 2, threshold: 0.5 },
    ]);
  }).pipe(Effect.provide(InMemoryOutcomeStore))
);
