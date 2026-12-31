// @effect-diagnostics asyncFunction:off
import { fakeLayer, fakePostgres } from "@homelab/pg/fake";
import { Postgres } from "@homelab/pg/postgres";
import { Effect, Layer } from "effect";
import { expect, it } from "vitest";

import { readTrainingAggregate } from "../server/src/training-aggregate.ts";
import { trainingLive } from "../server/src/training-live.ts";
import { TrainingSource } from "../server/src/training-source.ts";
import { promote } from "./support/training-outcomes.ts";
import { publishTrainingRun } from "./support/training-run.ts";

const aggregateColumns = [
  { name: "data" },
  { name: "main_completed_at" },
  { name: "main_audit_at" },
  { name: "main_audit_status" },
  { name: "publication_blocker" },
];
it("reads the newest publication using the shared identifier shapes", async () => {
  const at = 1_770_000_000_000;
  const fixtures: string[] = [];
  const fake = fakePostgres(({ text, parameters }) => {
    if (text.includes("INSERT INTO model_reconciliation_runs")) {
      const data = parameters.at(-1);
      if (typeof data === "string") {
        fixtures.push(data);
      }
      return { _tag: "rows", columns: [], rows: [] };
    }
    if (text.includes("FROM model_reconciliation_runs")) {
      const selected = text.includes("ORDER BY r.published_seq DESC")
        ? fixtures.at(-1)
        : fixtures[0];
      return {
        _tag: "rows",
        columns: aggregateColumns,
        rows: [[selected ?? null, String(at), null, null, null]],
      };
    }
    return {
      _tag: "rows",
      columns: [{ name: "at" }, { name: "status" }],
      rows: [],
    };
  });
  // slop: Vitest is the program entry point.
  const view = await Effect.runPromise(
    Effect.gen(function* () {
      yield* publishTrainingRun(at, at, 65, "earlier-publication");
      yield* publishTrainingRun(at, at - 500, 64);
      const { sql } = yield* Postgres;
      return yield* readTrainingAggregate(sql, at - 500);
    }).pipe(Effect.provide(fakeLayer(fake)))
  );
  expect(view.run?.runId).toBe("test-run");
  expect(view.run?.completedAt).toBe(at - 500);
  expect(view.freshness.status).toBe("stale");
  expect(
    fake
      .queries()
      .find(({ text }) => text.includes("FROM model_reconciliation_runs"))?.text
  ).toContain("ORDER BY r.published_seq DESC, r.completed_at DESC");
});

it.each([
  {
    name: "older overlap with later wall time, hidden behind success",
    auditSeq: 1,
    offset: 1000,
    blocked: true,
    status: "succeeded",
    hiddenBlocker: "skipped-overlap",
    freshness: "stale",
    live: "skipped",
    result: "stale-evidence",
    health: 0,
  },
  {
    name: "older failed audit tied with the run cutoff",
    auditSeq: 1,
    offset: 0,
    blocked: true,
    status: "succeeded",
    hiddenBlocker: "failed",
    freshness: "stale",
    live: "failed",
    result: "stale-evidence",
    health: 0,
  },
  {
    name: "new run strictly later than the blocking audit",
    auditSeq: 1,
    offset: -1,
    blocked: false,
    status: "succeeded",
    hiddenBlocker: "skipped-overlap",
    freshness: "fresh",
    live: "available",
    result: "serving-unavailable",
    health: 2,
  },
  {
    name: "later overlap despite earlier wall time",
    auditSeq: 3,
    offset: -500,
    blocked: true,
    status: "skipped-overlap",
    freshness: "stale",
    live: "skipped",
    result: "stale-evidence",
    health: 0,
  },
  {
    name: "later successful audit",
    auditSeq: 3,
    offset: 1000,
    blocked: false,
    status: "succeeded",
    freshness: "fresh",
    live: "available",
    result: "serving-unavailable",
    health: 2,
  },
  {
    name: "post-reset empty evidence",
    auditSeq: 0,
    offset: 0,
    blocked: false,
    status: null,
    freshness: "empty",
    live: "empty",
    result: "stale-evidence",
    health: 0,
  },
  {
    name: "future cutoff",
    cutoffOffset: 60_000,
    blockedReason: "Reconciliation evidence is dated in the future.",
    auditSeq: 0,
    offset: 0,
    blocked: false,
    status: null,
    freshness: "stale",
    live: "available",
    result: "stale-evidence",
    health: 1,
  },
  {
    name: "future timestamp-ranked run before a normal publication",
    futureMain: true,
    blockedReason: "Reconciliation evidence is dated in the future.",
    auditSeq: 0,
    offset: 0,
    blocked: false,
    status: null,
    freshness: "stale",
    live: "available",
    result: "stale-evidence",
    health: 1,
  },
  {
    name: "future timestamp-ranked run with an independently stale cutoff",
    futureMain: true,
    cutoffOffset: -37 * 3_600_000,
    auditSeq: 0,
    offset: 0,
    blocked: false,
    status: null,
    freshness: "stale",
    live: "available",
    result: "stale-evidence",
    health: 1,
  },
])(
  "gates release with $name",
  async ({
    auditSeq,
    offset,
    blocked,
    status,
    freshness,
    live,
    result,
    health,
    cutoffOffset = -1000,
    futureMain,
    hiddenBlocker,
    blockedReason = "Reconciliation evidence is stale.",
  }) => {
    // slop: fixture cutoff is relative to the release handler's clock.
    const now = Date.now();
    const runAt = now + cutoffOffset;
    let fixture: string | null = null;
    const fake = fakePostgres(({ text, parameters }) => {
      if (text.includes("INSERT INTO model_reconciliation_runs")) {
        fixture = parameters.at(-1) ?? null;
      }
      if (text.includes("pg_try_advisory_xact_lock")) {
        return {
          _tag: "rows",
          columns: [{ name: "locked", typeOid: 16 }],
          rows: [["t"]],
        };
      }
      if (text.includes("FROM model_reconciliation_runs")) {
        expect(text).toContain("ORDER BY published_seq DESC, at DESC, id DESC");
        expect(text).toContain(
          "b.published_seq > r.published_seq OR b.at >= r.completed_at"
        );
        expect(text).toContain("b.status <> 'succeeded'");
        expect(text).toContain("ORDER BY r.completed_at DESC, r.run_id DESC");
        expect(text).toContain("ORDER BY at DESC, id DESC");
        expect(text).not.toMatch(
          /published_seq IS NULL|legacy_audit|NULLS LAST/u
        );
        const candidate =
          hiddenBlocker ?? (status === "succeeded" ? null : status);
        const publicationBlocker =
          auditSeq > 2 || offset >= 0 ? candidate : null;
        return {
          _tag: "rows",
          columns: aggregateColumns,
          rows: [
            [
              fixture,
              fixture === null
                ? null
                : String(futureMain ? now + 60_000 : runAt),
              status === null ? null : String(runAt + offset),
              status,
              publicationBlocker,
            ],
          ],
        };
      }
      return { _tag: "rows", columns: [], rows: [] };
    });
    let healthChecks = 0;
    const sourceLayer = trainingLive({
      readHealth: Effect.sync(() => {
        healthChecks += 1;
        return null;
      }),
      releaseConfigured: true,
      switchModel: () => Effect.succeed("failed"),
    });
    // slop: Vitest is the program entry point.
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        if (freshness !== "empty") {
          yield* publishTrainingRun(runAt, runAt, 65);
        }
        const postgres = yield* Postgres;
        const view = yield* readTrainingAggregate(postgres.sql, now);
        const source = yield* TrainingSource;
        const liveView = yield* source.read;
        const releaseResult = yield* source.change(
          "synthetic-operator",
          promote
        );
        return { live: liveView, view, releaseResult };
      }).pipe(
        Effect.provide(sourceLayer.pipe(Layer.provideMerge(fakeLayer(fake))))
      )
    );
    expect(outcome.view.publicationBlocker !== null).toBe(blocked);
    expect(outcome.view.freshness.status).toBe(freshness);
    expect(outcome.live._tag).toBe(live);
    if (outcome.live._tag === "available" && freshness === "stale") {
      expect(outcome.live.releaseBlockedReason).toBe(blockedReason);
    }
    expect(outcome.releaseResult).toBe(result);
    expect(healthChecks).toBe(health);
  }
);
