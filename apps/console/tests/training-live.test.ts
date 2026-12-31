// @effect-diagnostics asyncFunction:off
import { once } from "node:events";

import type { ReleaseChange } from "@homelab/api/training";
import { DEFAULT_PG_CONFIG } from "@homelab/pg/config";
import { fakeLayer, fakePostgres } from "@homelab/pg/fake";
import { layer } from "@homelab/pg/live";
import { Postgres } from "@homelab/pg/postgres";
import { ConfigProvider, Effect, Redacted } from "effect";
import { expect, it } from "vitest";

import { readTrainingAggregate } from "../server/src/training-aggregate.ts";
import { TrainingSourceLive } from "../server/src/training-live.ts";
import { servingAdapter } from "../server/src/training-serving.ts";
import { TrainingSource } from "../server/src/training-source.ts";
import {
  candidateStage,
  encode,
  failRollbackJournal,
  pendingPromotion,
  pendingReleaseNotice,
  promote,
  requestedReleases,
  restoreRollbackJournal,
  rollback,
} from "./support/training-outcomes.ts";
import {
  publishTrainingRun,
  writeTrainingArtifacts,
} from "./support/training-run.ts";
import { syntheticServing } from "./support/training-serving.ts";
// slop: Vitest entry explicitly opts into a disposable database.
const database = process.env.CONSOLE_TRAINING_TEST_DATABASE_URL;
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
        columns: [{ name: "data" }],
        rows: selected === undefined ? [] : [[selected]],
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

it("defaults to no training source", async () => {
  const read = Effect.flatMap(TrainingSource, (source) => source.read).pipe(
    Effect.provide(TrainingSourceLive),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnvRecord({})
    )
  );
  // slop: Vitest is the program entry point.
  expect(await Effect.runPromise(read)).toEqual({ _tag: "unconfigured" });
});

it("accepts build metadata versions in serving health checks", async () => {
  const serving = syntheticServing();
  serving.version = "v1.2.3+build.7";
  const { server } = serving;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  // slop: the test owns the synthetic Node listener and always closes it.
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      expect.fail("Synthetic serving listener unavailable");
    }
    const adapter = servingAdapter(
      new URL(`http://127.0.0.1:${address.port}/readyz`)
    );
    // slop: Vitest is the program entry point.
    expect(await Effect.runPromise(adapter.readHealth)).toBe("v1.2.3+build.7");
  } finally {
    server.close();
  }
});

it.skipIf(!database)(
  "uses production composition on Postgres and verifies serving before committing",
  async () => {
    const serving = syntheticServing();
    const { server } = serving;
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    // slop: the test owns the synthetic Node listener and always closes it.
    try {
      const address = server.address();
      if (!address || typeof address === "string" || !database) {
        expect.fail("Synthetic services unavailable");
      }
      const production = <A, E>(
        operation: Effect.Effect<A, E, TrainingSource>,
        url = database
      ) =>
        // slop: Vitest is the program entry point.
        Effect.runPromise(
          operation.pipe(
            Effect.provide(TrainingSourceLive),
            Effect.provideService(
              ConfigProvider.ConfigProvider,
              ConfigProvider.fromEnvRecord({
                CONSOLE_TRAINING_DATABASE_URL: url,
                CONSOLE_TRAINING_ENABLED: "true",
                CONSOLE_TRAINING_HEALTH_URL: `http://127.0.0.1:${address.port}/readyz`,
                CONSOLE_TRAINING_RELEASE_TOKEN: "synthetic",
                CONSOLE_TRAINING_RELEASE_URL: `http://127.0.0.1:${address.port}/switch`,
              })
            )
          )
        );
      const db = <A, E>(operation: Effect.Effect<A, E, Postgres>) =>
        // slop: Vitest executes the synthetic Postgres setup.
        Effect.runPromise(
          operation.pipe(
            Effect.provide(
              layer({ ...DEFAULT_PG_CONFIG, url: Redacted.make(database) })
            )
          )
        );
      // slop: fixture timestamps are relative to the production system clock.
      const completedAt = Date.now() - 1000;
      const publish = (at: number, matchedEligibleCount: number) =>
        db(publishTrainingRun(completedAt, at, matchedEligibleCount));
      const read = Effect.flatMap(TrainingSource, (source) => source.read);
      const change = (request: ReleaseChange = promote) =>
        Effect.flatMap(TrainingSource, (source) =>
          source.change("synthetic-operator", request)
        );
      expect((await production(read))._tag).toBe("empty");
      const denied = new URL(database);
      denied.username = "training_test_denied";
      expect((await production(read, denied.toString()))._tag).toBe(
        "permission-denied"
      );
      const unreachable = new URL(database);
      unreachable.port = "1";
      expect((await production(read, unreachable.toString()))._tag).toBe(
        "unreachable"
      );
      await db(writeTrainingArtifacts(completedAt));
      await publish(completedAt - 48 * 60 * 60 * 1000, 65);
      expect(await production(change())).toBe("stale-evidence");
      await publish(completedAt, 5);
      expect(await production(change())).toBe("not-eligible");
      await publish(completedAt, 65);
      const result = await production(read);
      expect(result).toMatchObject({
        _tag: "available",
        snapshot: {
          manualCorrectionsConsumed: 2,
          shadowComparison: { window: { through: completedAt } },
        },
      });
      expect(encode(result)).not.toMatch(
        /private-synthetic-subject|\/private\/synthetic/u
      );
      expect(
        await production(change({ ...promote, confirmation: false }))
      ).toBe("confirmation-required");
      await db(failRollbackJournal);
      expect(await production(change())).toBe("serving-unavailable");
      expect(await db(requestedReleases)).toEqual([pendingPromotion]);
      await db(restoreRollbackJournal);
      await publish(completedAt, 5);
      expect(await production(read)).toMatchObject({
        promotionBlockedReason: "Resolve the pending release before promoting.",
        releases: [{ previousRunId: "current", servingRunId: "current" }],
      });
      expect(await production(read)).not.toHaveProperty("releaseBlockedReason");
      expect(await production(change())).toBe("conflict");
      expect(
        await production(
          change({
            ...rollback,
            expectedServingRunId: "current",
          })
        )
      ).toBe("rolled-back");
      expect(await db(requestedReleases)).toEqual([]);
      expect(serving.version).toBe("mock-v1");
      expect(serving.mutations).toEqual(["mock-v2", "mock-v1"]);
      serving.failReadback = false;
      await publish(completedAt, 65);
      const applying = production(change());
      await expect.poll(() => serving.holdSwitch !== undefined).toBe(true);
      // slop: release the synthetic HTTP barrier even when the assertion fails.
      try {
        expect(await db(requestedReleases)).toEqual([pendingPromotion]);
        expect(await production(read)).toMatchObject(pendingReleaseNotice);
        expect(await production(change())).toBe("conflict");
      } finally {
        serving.holdSwitch?.();
      }
      expect(await applying).toBe("applied");
      expect(await db(requestedReleases)).toEqual([]);
      expect(await production(change())).toBe("conflict");
      expect(serving.version).toBe("mock-v2");
      expect(await db(candidateStage)).toEqual([{ stage: "promote" }]);
      expect(await production(read)).toMatchObject({
        releases: [{ previousRunId: "current", servingRunId: "candidate" }],
      });
      expect(await production(change(rollback))).toBe("applied");
      expect(serving.version).toBe("mock-v1");
      expect(await production(read)).toMatchObject({
        releases: [{ previousRunId: null, servingRunId: "current" }],
      });
    } finally {
      server.close();
      await once(server, "close");
    }
  },
  20_000
);
