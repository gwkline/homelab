// @effect-diagnostics asyncFunction:off
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { ReleaseChange } from "@homelab/api/training";
import { DEFAULT_PG_CONFIG } from "@homelab/pg/config";
import { layer } from "@homelab/pg/live";
import { Postgres } from "@homelab/pg/postgres";
import { ConfigProvider, Effect, Redacted } from "effect";
import { expect, it } from "vitest";

import { TrainingSourceLive } from "../server/src/training-live.ts";
import { TrainingSource } from "../server/src/training-source.ts";
import {
  candidateStage,
  decodeSwitch,
  encode,
  pendingPromotion,
  pendingReleaseNotice,
  promote,
  requestedReleases,
  rollback,
  testOutcomes,
} from "./support/training-outcomes.ts";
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
    let version = "mock-v1";
    let failReadback = true;
    let holdSwitch: (() => void) | undefined;
    const mutations: string[] = [];
    const handleRequest = async (
      request: IncomingMessage,
      response: ServerResponse
    ) => {
      if (request.url === "/readyz") {
        const model_version =
          version === "mock-v2" && failReadback ? "different-v2" : version;
        response.setHeader("content-type", "application/json");
        response.end(encode({ model_version, ok: true }));
        return;
      }
      if (
        request.url !== "/switch" ||
        request.headers.authorization !== "Bearer synthetic" ||
        !request.headers["idempotency-key"]
      ) {
        response.writeHead(403).end();
        return;
      }
      const raw = [];
      for await (const chunk of request) {
        raw.push(Buffer.from(chunk));
      }
      const { expectedVersion, targetVersion } = decodeSwitch(
        Buffer.concat(raw).toString()
      );
      if (version !== expectedVersion) {
        response.writeHead(409).end();
        return;
      }
      mutations.push(targetVersion);
      if (!failReadback && targetVersion === "mock-v2") {
        await new Promise<void>((resolve) => {
          holdSwitch = resolve;
        });
      }
      version = targetVersion;
      response.writeHead(204).end();
    };
    const server = createServer((request, response) => {
      void handleRequest(request, response);
    });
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
      const createdAt = completedAt - 10 * 24 * 60 * 60 * 1000;
      const baseArtifact = {
        createdAt,
        datasetDigest: `sha256:${"a".repeat(64)}`,
        gitSha: "b".repeat(40),
        metrics: {},
        registryNamespace: "personal-models/email-classifier",
        specDigest: `sha256:${"c".repeat(64)}`,
        stageStartedAt: createdAt + 2,
        taskId: "email-classifier",
      };
      const current = {
        ...baseArtifact,
        artifactId: "current",
        modelVersion: "mock-v1",
        parentArtifactId: null,
        stage: "promote",
      };
      const candidate = {
        ...baseArtifact,
        artifactId: "candidate",
        createdAt: createdAt + 1,
        modelVersion: "mock-v2",
        parentArtifactId: "current",
        stage: "canary",
      };
      const publish = (at: number, matchedEligibleCount: number) =>
        db(
          Effect.gen(function* () {
            const { sql } = yield* Postgres;
            const side = (lineage: typeof current | typeof candidate) => ({
              ...testOutcomes,
              artifactId: lineage.artifactId,
              lineage,
              matchedEligibleCount,
              missingScores: 0,
              modelVersion: lineage.modelVersion,
            });
            const gate = {
              count: 65,
              interval: { count: 65, estimate: 0.96, lower: 0.9, upper: 0.99 },
              metric: "respond-recall",
              minLowerBound: 0.8,
              minSamples: 30,
              status: "passed",
            };
            const run = {
              candidateVersion: candidate.modelVersion,
              completedAt: at,
              coverage: {
                confirmedCount: 65,
                coverageRate: 65 / 70,
                eligiblePredictions: 70,
                pendingCount: 5,
                proxyCount: 10,
              },
              currentVersion: current.modelVersion,
              frozenGates: [{ ...gate, kind: "frozen" }],
              horizonDays: 7,
              lineage: { candidate, current },
              lossAvailable: false,
              manualCorrectionsConsumed: 2,
              mode: "live",
              outcomes: testOutcomes,
              privatePath: "/private/synthetic",
              rollingGates: [{ ...gate, kind: "rolling" }],
              runId: "test-run",
              schemaVersion: 1,
              shadowComparison: {
                blockReasons: [],
                candidate: side(candidate),
                current: side(current),
                leakageChecked: true,
                leakageDetected: false,
                matchedEligibleCount,
                pairedBaseline: {
                  count: 65,
                  lowerDelta: -0.02,
                  metric: "respond-recall",
                  minDelta: -0.05,
                  passed: true,
                },
                promotionEligible: true,
                window: { from: at - 10_000, horizonDays: 7, through: at },
              },
              subject: "private-synthetic-subject",
              taskId: "email-classifier",
            };
            yield* sql`INSERT INTO model_reconciliation_runs (run_id, task_id, completed_at, mode, data)
          VALUES ('test-run', 'email-classifier', ${at}, 'live', ${encode(run)}::jsonb)
          ON CONFLICT (run_id) DO UPDATE SET data = EXCLUDED.data, completed_at = EXCLUDED.completed_at`;
          })
        );
      const read = Effect.flatMap(TrainingSource, (source) => source.read);
      const change = (request: ReleaseChange = promote) =>
        Effect.flatMap(TrainingSource, (source) =>
          source.change("synthetic-operator", request)
        );
      expect((await production(read))._tag).toBe("empty");
      const denied = new URL(database);
      denied.username = "model_factory_console_reader";
      expect((await production(read, denied.toString()))._tag).toBe(
        "permission-denied"
      );
      const unreachable = new URL(database);
      unreachable.port = "1";
      expect((await production(read, unreachable.toString()))._tag).toBe(
        "unreachable"
      );
      await db(
        Effect.gen(function* () {
          const { sql } = yield* Postgres;
          for (const data of [current, candidate]) {
            yield* sql`INSERT INTO model_artifacts (id, data) VALUES (${data.artifactId}, ${encode(data)}::jsonb)`;
          }
        })
      );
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
      expect(await production(change())).toBe("rolled-back");
      expect(version).toBe("mock-v1");
      expect(mutations).toEqual(["mock-v2", "mock-v1"]);
      failReadback = false;
      const applying = production(change());
      await expect.poll(() => holdSwitch !== undefined).toBe(true);
      // slop: release the synthetic HTTP barrier even when the assertion fails.
      try {
        expect(await db(requestedReleases)).toEqual([pendingPromotion]);
        expect(await production(read)).toMatchObject(pendingReleaseNotice);
        expect(await production(change())).toBe("conflict");
      } finally {
        holdSwitch?.();
      }
      expect(await applying).toBe("applied");
      expect(await db(requestedReleases)).toEqual([]);
      expect(await production(change())).toBe("conflict");
      expect(version).toBe("mock-v2");
      expect(await db(candidateStage)).toEqual([{ stage: "promote" }]);
      expect(await production(read)).toMatchObject({
        releases: [{ previousRunId: "current", servingRunId: "candidate" }],
      });
      expect(await production(change(rollback))).toBe("applied");
      expect(version).toBe("mock-v1");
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
