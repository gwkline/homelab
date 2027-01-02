// @effect-diagnostics asyncFunction:off
import { once } from "node:events";

import type { ReleaseChange } from "@homelab/api/training";
import { DEFAULT_PG_CONFIG } from "@homelab/pg/config";
import { layer } from "@homelab/pg/live";
import type { Postgres } from "@homelab/pg/postgres";
import { ConfigProvider, Effect, Redacted } from "effect";
import { expect, it } from "vitest";

import { TrainingSourceLive } from "../server/src/training-live.ts";
import { TrainingSource } from "../server/src/training-source.ts";
import {
  auditFailure,
  candidateStage,
  clearAudit,
  encode,
  failAppliedCommit,
  failRollbackJournal,
  grantReconciliationRead,
  otherSourceSnapshot,
  pendingPromotion,
  pendingReleaseNotice,
  promote,
  requestedReleases,
  restoreAppliedCommit,
  restoreRollbackJournal,
  rollback,
  rollbackRelease,
  setReleaseJournalVisible,
  withMissingArtifactView,
} from "./support/training-outcomes.ts";
import {
  publishTrainingRun,
  setTrainingSchemaVersion,
  trainingSourceId,
  writeTrainingArtifacts,
} from "./support/training-run.ts";
import { syntheticServing } from "./support/training-serving.ts";
// slop: Vitest entry explicitly opts into a disposable database.
const database = process.env.CONSOLE_TRAINING_TEST_DATABASE_URL;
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
        url = database,
        readOnly = false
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
                CONSOLE_MODELS_EMAIL_URL: `http://127.0.0.1:${address.port}`,
                ...(readOnly
                  ? {}
                  : {
                      CONSOLE_TRAINING_RELEASE_TOKEN: "synthetic",
                      CONSOLE_TRAINING_RELEASE_URL: `http://127.0.0.1:${address.port}/switch`,
                    }),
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
      await db(auditFailure("other-personal", completedAt + 1));
      expect(await db(otherSourceSnapshot(completedAt + 1))).toMatchObject({
        audit: { status: "failed" },
        run: null,
        sourceId: "other-personal",
      });
      const result = await production(read);
      expect(result).toMatchObject({
        _tag: "available",
        snapshot: {
          manualCorrectionsConsumed: 2,
          shadowComparison: {
            window: { from: completedAt - 10_000, through: completedAt },
          },
        },
      });
      expect(encode(result)).not.toMatch(
        /private-synthetic-subject|private-synthetic-from|\/private\/synthetic/u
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
      await db(grantReconciliationRead);
      expect(await production(read, denied.toString(), true)).toMatchObject({
        _tag: "available",
        releaseBlockedReason: "Release controller is not configured.",
      });
      await db(setTrainingSchemaVersion(2));
      const malformedPending = await production(read);
      expect.soft(malformedPending).toMatchObject({
        _tag: "available",
        promotionBlockedReason: "Resolve the pending release before promoting.",
        releases: [
          {
            previousRunId: "current",
            servingRunId: "current",
            servingVerified: true,
          },
        ],
      });
      expect(malformedPending).not.toHaveProperty("releaseBlockedReason");
      expect.soft(await production(read, denied.toString(), true)).toEqual({
        _tag: "permission-denied",
      });
      expect(
        await production(
          change({
            ...rollback,
            expectedServingRunId: "current",
          })
        )
      ).toBe("rolled-back");
      expect(await db(requestedReleases)).toEqual([]);
      await db(setTrainingSchemaVersion(1));
      expect(serving.version).toBe("mock-v1");
      expect(serving.mutations).toEqual(["mock-v2", "mock-v1"]);
      serving.failReadback = false;
      await publish(completedAt, 65);
      await db(failAppliedCommit);
      const failing = production(change());
      await expect.poll(() => serving.holdSwitch !== undefined).toBe(true);
      serving.holdSwitch?.();
      expect(await failing).toBe("rolled-back");
      expect(serving.version).toBe("mock-v1");
      expect(await db(candidateStage)).toEqual([{ stage: "canary" }]);
      await db(restoreAppliedCommit);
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
      expect(await production(read)).toMatchObject(rollbackRelease);
      expect
        .soft(await production(read))
        .toHaveProperty("releases.0.servingVerified", true);
      serving.unhealthy = true;
      expect(await production(change())).toBe("serving-unavailable");
      expect(await production(read)).toMatchObject({
        promotionBlockedReason:
          "The classifier did not report a healthy serving version.",
        ...rollbackRelease,
      });
      expect(await production(read)).not.toHaveProperty("releaseBlockedReason");
      expect
        .soft(await production(read))
        .toHaveProperty("releases.0.servingVerified", false);
      await publish(completedAt - 48 * 60 * 60 * 1000, 65);
      expect(await production(change())).toBe("stale-evidence");
      expect(await production(read)).toMatchObject({
        promotionBlockedReason: "Reconciliation evidence is stale.",
        ...rollbackRelease,
      });
      await publish(completedAt, 65);
      await db(auditFailure(trainingSourceId, completedAt + 1));
      expect(await production(change())).toBe("stale-evidence");
      expect(await production(read)).toMatchObject({
        promotionBlockedReason:
          "Email reconciliation did not complete successfully.",
        ...rollbackRelease,
      });
      await db(setTrainingSchemaVersion(2));
      const malformed = await production(read);
      expect.soft(malformed).toMatchObject({
        _tag: "available",
        promotionBlockedReason:
          "Email reconciliation did not complete successfully.",
        ...rollbackRelease,
      });
      expect(malformed).not.toHaveProperty("releaseBlockedReason");
      expect(await production(change(rollback))).toBe("applied");
      expect(serving.version).toBe("mock-v1");
      expect(await production(read)).toMatchObject({
        _tag: "available",
        promotionBlockedReason:
          "Email reconciliation did not complete successfully.",
        releases: [
          {
            previousRunId: null,
            servingRunId: "current",
            servingVerified: true,
          },
        ],
      });
      await db(setTrainingSchemaVersion(1));
      await db(clearAudit(trainingSourceId));
      expect(await production(read)).toMatchObject({
        releases: [{ previousRunId: null, servingRunId: "current" }],
      });
      serving.version = "out-of-band-version";
      await db(setReleaseJournalVisible(false));
      // slop: restore the disposable journal even if the assertion fails.
      try {
        expect(await production(read, database, true)).toMatchObject({
          _tag: "available",
          releaseBlockedReason: "Release controller is not configured.",
          releases: [],
          snapshot: { manualCorrectionsConsumed: 2 },
        });
      } finally {
        await db(setReleaseJournalVisible(true));
      }
      const missingView = withMissingArtifactView(() =>
        production(read, database, true)
      );
      expect(await db(missingView)).toEqual({ _tag: "unreachable" });
    } finally {
      server.close();
      await once(server, "close");
    }
  },
  20_000
);
