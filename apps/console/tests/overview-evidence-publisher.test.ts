import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Fiber, FileSystem, Layer } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  collectOverviewEvidence,
  publishOverviewEvidence,
} from "../server/src/overview-evidence-publisher.ts";
import {
  OverviewEvidenceLive,
  OverviewEvidenceSource,
} from "../server/src/overview-evidence-rpc.ts";
import { scheduledRun } from "../server/src/overview-evidence-run-status.ts";
import { iso } from "../server/src/overview-evidence-time.ts";
import {
  at,
  deployed,
  fixture,
  gib,
  head,
  now,
} from "./overview-evidence-publisher-fixture.ts";

it.each([
  { active: 1, age: 2, state: "ok" },
  { active: 1, age: 0.5, state: "overdue" },
  { active: 1, age: 25, state: "overdue" },
  { active: 0, age: 2, state: "overdue" },
])(
  "reports $state for a run started $age hours ago with $active active pods",
  ({ active, age, state }) => {
    const name = "pg-backup";
    const lastSuccessfulTime = at(25);
    const run = scheduledRun(
      {
        metadata: { creationTimestamp: at(72), name, uid: name },
        spec: {},
        status: { lastSuccessfulTime },
      },
      [
        {
          metadata: {
            creationTimestamp: at(age),
            name: "pg-backup-test",
            ownerReferences: [
              { controller: true, kind: "CronJob", name, uid: name },
            ],
            uid: "pg-backup-test",
          },
          status: { active },
        },
      ],
      24,
      now,
      false
    );
    expect(run).toMatchObject({ at: lastSuccessfulTime, state });
    if (state === "ok") {
      expect(run.note).toContain("still in progress");
    }
  }
);

it.effect(
  "publishes the observed scopes and conservative SSD bytes through the real file reader",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(now);
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        const path = `${dir}/overview.json`;
        const config = Layer.succeed(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({
            CONSOLE_OVERVIEW_EVIDENCE_PATH: path,
            CONSOLE_PERSONAL_EVIDENCE_ONLY: "false",
          })
        );
        const reader = OverviewEvidenceLive.pipe(
          Layer.provide(Layer.mergeAll(NodeFileSystem.layer, config))
        );
        yield* Effect.gen(function* () {
          const { read } = yield* OverviewEvidenceSource;
          expect((yield* read).deploy.state).toBe("unavailable");
          yield* publishOverviewEvidence(fixture({ missingDrill: true }), path);
          const first = yield* read;
          expect(first.provenance.sources.map(({ status }) => status)).toEqual([
            "live",
            "live",
            "live",
            "live",
          ]);
          expect(first.workT3Capacity).toMatchObject({
            ephemeralLimitBytes: 26 * gib,
            ephemeralUsedBytes: 12 * gib,
            lastEvictionCause: "Evicted; storage-specific cause not recorded.",
            observedAt: iso(now - 20_000),
            sharedSsdAvailableBytes: 40 * gib,
            state: "available",
          });
          expect(first.deploy).toMatchObject({
            deployedRevision: deployed,
            lastPassOutcome: "partial",
            latestGreenMainRevision: head,
          });
          expect(first.deploy.deferredWorkloads).toMatchObject([
            { name: "work-t3code" },
          ]);
          expect(first.datasets).toMatchObject([
            {
              backup: {
                lastCompletedAt: null,
                note: expect.stringContaining("First run in progress"),
                state: "never",
              },
              id: "nas",
              restore: { lastVerifiedAt: null, state: "unavailable" },
            },
            {
              backup: { state: "suspended-template" },
              id: "photos",
              restore: { state: "suspended-template" },
            },
            {
              backup: { lastCompletedAt: at(1), state: "ok" },
              id: "postgres",
              restore: { state: "suspended-template" },
            },
            {
              backup: { state: "never" },
              id: "work-t3",
              restore: { state: "disabled" },
            },
            {
              backup: { lastCompletedAt: at(1), state: "ok" },
              id: "executor",
              restore: { lastVerifiedAt: null, state: "disabled" },
            },
          ]);
          expect(first.datasets[0]?.backup.note).toContain(
            "Monthly repository verification is not confirmed."
          );
          expect(yield* fs.readDirectory(dir)).toEqual(["overview.json"]);

          yield* publishOverviewEvidence(fixture({ denied: true }), path);
          const denied = yield* read;
          expect(denied.provenance.sources.map(({ status }) => status)).toEqual(
            ["live", "live", "denied", "live"]
          );
          expect(
            denied.datasets.find(({ id }) => id === "postgres")?.backup.state
          ).toBe("unavailable");
          expect(
            denied.datasets.find(({ id }) => id === "executor")?.backup.state
          ).toBe("ok");

          yield* publishOverviewEvidence(fixture({ recreation: true }), path);
          const recovered = yield* read;
          expect(
            recovered.provenance.sources.map(({ status }) => status)
          ).toEqual(["live", "live", "live", "live"]);
          expect(
            recovered.datasets.find(({ id }) => id === "postgres")?.backup
          ).toMatchObject({ lastCompletedAt: null, state: "never" });
          yield* TestClock.adjust("3 minutes");
          const stale = yield* read;
          expect(stale.provenance.sources.map(({ status }) => status)).toEqual([
            "stale",
            "stale",
            "stale",
            "stale",
          ]);
          expect(stale.workT3Capacity).toMatchObject({
            sharedSsdAvailableBytes: null,
            state: "partial",
          });
        }).pipe(Effect.provide(reader));
      })
    ).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect.each(["missing", "inconsistent", "stale"] as const)(
  "does not publish build-safe capacity for %s SSD telemetry",
  (ssd) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(now);
      const snapshot = yield* collectOverviewEvidence(fixture({ ssd }));
      expect(snapshot.workT3Capacity).toMatchObject({
        sharedSsdAvailableBytes: null,
        state: "partial",
      });
      expect(
        snapshot.provenance.sources.find(({ id }) => id === "work-t3")?.status
      ).toBe(ssd === "stale" ? "stale" : "unavailable");
    })
);

it.effect.each([
  { offsetMs: 1000, usedBytes: 12 * gib },
  { offsetMs: 3000, usedBytes: null },
  { offsetMs: -121_000, usedBytes: null },
])(
  "uses the kubelet response time to validate pod storage ($offsetMs ms)",
  ({ offsetMs, usedBytes }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(now);
      const input = fixture({ podSampleOffsetMs: offsetMs });
      const pending = yield* collectOverviewEvidence({
        ...input,
        workPodStats: (schema) =>
          Effect.sleep("2 seconds").pipe(
            Effect.andThen(input.workPodStats(schema))
          ),
      }).pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const snapshot = yield* Fiber.join(pending);
      expect(snapshot.workT3Capacity.ephemeralUsedBytes).toBe(usedBytes);
    })
);

it.effect(
  "keeps acknowledged deployment separate from unknown pass state",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(now);
      const snapshot = yield* collectOverviewEvidence(
        fixture({ deployRecord: false })
      );
      expect(snapshot.deploy).toMatchObject({
        deployedRevision: deployed,
        lastPassOutcome: "unknown",
        latestGreenMainRevision: null,
        state: "partial",
      });
    })
);
