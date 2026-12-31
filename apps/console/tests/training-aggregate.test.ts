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
  { name: "at" },
  { name: "status" },
  { name: "blocks_run", typeOid: 16 },
  { name: "legacy_cutoff_in_future", typeOid: 16 },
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
        rows: [[selected ?? null, null, null, "\u0000", "\u0000"]],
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
  expect(view.freshness.status).toBe("fresh");
  expect(
    fake
      .queries()
      .find(({ text }) => text.includes("FROM model_reconciliation_runs"))?.text
  ).toContain("ORDER BY r.published_seq DESC NULLS LAST, r.completed_at DESC");
});

const auditResponse = (
  text: string,
  runAt: number,
  runSeq: number | null,
  auditSeq: number | null,
  later: boolean,
  succeeded: boolean | undefined,
  hiddenLegacy: boolean | undefined
) => {
  const usesEitherNull =
    /a\.published_seq IS NULL OR r\.published_seq IS NULL\s+THEN a\.at >= r\.completed_at/u.test(
      text
    );
  const audit = {
    at: runAt + (later ? 1000 : -500),
    id: `audit-${"0".repeat(64)}`,
    status: succeeded ? "succeeded" : "skipped-overlap",
  };
  const legacyAudits = [
    {
      at: audit.at - 1000,
      id: `audit-${"a".repeat(64)}`,
      status: "succeeded",
    },
    audit,
  ];
  const byTime = text.includes("at DESC, id DESC");
  const latest =
    auditSeq === null
      ? (legacyAudits.toSorted(
          (a, b) => (byTime ? b.at - a.at : 0) || b.id.localeCompare(a.id)
        )[0] ?? audit)
      : audit;
  const legacyBlocks = usesEitherNull
    ? latest.at >= runAt
    : runSeq === null && (auditSeq !== null || latest.at >= runAt);
  const blocks =
    runSeq === null || auditSeq === null ? legacyBlocks : auditSeq > runSeq;
  const legacyWouldBlock =
    hiddenLegacy && text.includes("legacy_audit.at >= legacy_run.completed_at");
  return [
    String(latest.at),
    latest.status,
    legacyWouldBlock || (latest.status !== "succeeded" && blocks)
      ? "\u0001"
      : "\u0000",
  ];
};

it.each([
  { runSeq: 2, auditSeq: 1, later: true, blocked: false },
  { runSeq: 2, auditSeq: 1, later: true, blocked: false, succeeded: true },
  {
    runSeq: 2,
    auditSeq: 1,
    later: false,
    blocked: true,
    succeeded: true,
    hiddenLegacy: true,
  },
  { runSeq: 2, auditSeq: 1, later: false, blocked: false, legacyFuture: true },
  { runSeq: 2, auditSeq: 3, later: false, blocked: true },
  { runSeq: 2, auditSeq: null, later: true, blocked: true },
  { runSeq: 2, auditSeq: null, later: false, blocked: false },
  { runSeq: null, auditSeq: 3, later: true, blocked: true },
  { runSeq: null, auditSeq: 3, later: false, blocked: false },
  { runSeq: null, auditSeq: null, later: true, blocked: true },
  { runSeq: null, auditSeq: null, later: false, blocked: false },
])(
  "gates release for run $runSeq and audit $auditSeq (later clock: $later)",
  async ({
    runSeq,
    auditSeq,
    later,
    blocked,
    succeeded,
    hiddenLegacy,
    legacyFuture,
  }) => {
    // slop: fixture cutoff is fresh relative to the release handler's clock.
    const at = Date.now() - 1000;
    const runAt = at - 500;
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
        expect(text).toContain(
          "ORDER BY published_seq DESC NULLS LAST, at DESC, id DESC"
        );
        expect(text).toContain("a.published_seq > r.published_seq");
        expect(text).toMatch(
          /FROM model_reconciliation_audit\s+WHERE legacy\.present = 1 AND task_id = 'email-classifier' AND mode = 'live'\s+AND published_seq IS NULL\s+ORDER BY at DESC, id DESC LIMIT 1\s+\) legacy_audit/u
        );
        return {
          _tag: "rows",
          columns: aggregateColumns,
          rows: [
            [
              fixture,
              ...auditResponse(
                text,
                runAt,
                runSeq,
                auditSeq,
                later,
                succeeded,
                hiddenLegacy
              ),
              legacyFuture && text.includes("AS legacy_cutoff_in_future")
                ? "\u0001"
                : "\u0000",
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
        yield* publishTrainingRun(runAt, runAt, 65);
        const postgres = yield* Postgres;
        const view = yield* readTrainingAggregate(postgres.sql, runAt);
        const source = yield* TrainingSource;
        const live = yield* source.read;
        const releaseResult = yield* source.change(
          "synthetic-operator",
          promote
        );
        return { live, view, releaseResult };
      }).pipe(
        Effect.provide(sourceLayer.pipe(Layer.provideMerge(fakeLayer(fake))))
      )
    );
    expect(outcome.view.audit?.status).toBe(
      succeeded ? "succeeded" : "skipped-overlap"
    );
    expect(outcome.view.auditBlocksRun).toBe(blocked);
    expect(outcome.view.freshness.status).toBe(
      legacyFuture ? "stale" : "fresh"
    );
    expect(outcome.live._tag).toBe(blocked ? "pending" : "available");
    expect(outcome.releaseResult).toBe(
      blocked || legacyFuture ? "stale-evidence" : "serving-unavailable"
    );
    expect(healthChecks).toBe(
      Number(!blocked) + Number(!blocked && !legacyFuture)
    );
  }
);
