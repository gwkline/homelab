import { it } from "@effect/vitest";
import { OverviewEvidence } from "@homelab/api/overview-evidence";
import {
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  PlatformError,
  Ref,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";
import { assert, expect } from "vitest";

import { OverviewEvidenceFixture } from "../server/src/overview-evidence-fixture.ts";
import {
  OverviewEvidenceLive,
  OverviewEvidenceSource,
} from "../server/src/overview-evidence-rpc.ts";
import { reduceOverviewIncidents } from "../web/src/overview/overview-incidents.ts";
import { syncedCredentials } from "./overview-credentials.fixture.ts";

const readEvidence = OverviewEvidenceSource.use(({ read }) => read);
const evidencePath = "/fixture/overview.json";
const encodeEvidence = Schema.encodeEffect(
  Schema.fromJsonString(OverviewEvidence)
);
const withConfig = (path?: string) =>
  Layer.succeed(
    ConfigProvider.ConfigProvider,
    ConfigProvider.fromEnvRecord(
      path === undefined ? {} : { CONSOLE_OVERVIEW_EVIDENCE_PATH: path }
    )
  );
const waiting = { asOf: null, data: null, state: "connecting" } as const;
const readings = {
  batch: waiting,
  credentials: syncedCredentials,
  machines: waiting,
  photos: null,
  workloads: waiting,
};

it.effect(
  "never derives filesystem free space from repeated claims or pod requests",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(3_600_000_000);
      const snapshot = yield* readEvidence.pipe(
        Effect.provide(OverviewEvidenceFixture)
      );
      const capacity = {
        ...snapshot.workT3Capacity,
        colocatedPvcClaims: [
          ...snapshot.workT3Capacity.colocatedPvcClaims,
          ...snapshot.workT3Capacity.colocatedPvcClaims,
        ],
        ephemeralRequestedBytes: 32 * 1024 ** 3,
        pvcCapacityBytes: 100 * 1024 ** 3,
        rootAvailableBytes: 8 * 1024 ** 3,
      };
      const view = reduceOverviewIncidents(
        readings,
        { ...snapshot, workT3Capacity: capacity },
        3_600_000_000
      );
      expect(view.capacity?.sharedSsdAvailableBytes).toBe(45.5 * 1024 ** 3);
      expect(view.capacity?.buildMarginBytes).toBe(20.5 * 1024 ** 3);
      const missing = reduceOverviewIncidents(
        readings,
        {
          ...snapshot,
          workT3Capacity: {
            ...capacity,
            sharedSsdAvailableBytes: null,
            state: "partial",
          },
        },
        3_600_000_000
      );
      expect(missing.capacity).toMatchObject({
        buildMarginBytes: null,
        ephemeralLimitBytes: 16 * 1024 ** 3,
        sharedSsdAvailableBytes: null,
      });
    })
);

it.effect(
  "does not count a suspended template, disabled drill, or scheduled seed as a verified restore",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(3_600_000_000);
      const snapshot = yield* readEvidence.pipe(
        Effect.provide(OverviewEvidenceFixture)
      );
      const view = reduceOverviewIncidents(
        readings,
        {
          ...snapshot,
          datasets: snapshot.datasets.map((dataset) =>
            dataset.id === "work-t3"
              ? {
                  ...dataset,
                  restore: {
                    lastVerifiedAt: null,
                    note: "Seed scheduled; manifest created, run unfinished",
                    state: "disabled",
                  },
                }
              : dataset
          ),
        },
        3_600_000_000
      );
      expect(
        view.datasets.find(({ id }) => id === "postgres")?.restore
      ).toMatchObject({
        lastVerifiedAt: null,
        state: "suspended-template",
      });
      expect(view.datasets.find(({ id }) => id === "work-t3")).toMatchObject({
        backup: { lastCompletedAt: null, state: "disabled" },
        restore: { lastVerifiedAt: null, state: "disabled" },
      });
      expect(
        view.datasets.find(({ id }) => id === "nas")?.restore
      ).toMatchObject({
        lastVerifiedAt: expect.any(String),
        state: "verified",
      });
    })
);

it.effect(
  "returns unknown measurements and protection when no publisher is configured",
  () =>
    Effect.gen(function* () {
      const snapshot = yield* readEvidence;
      assert.isEmpty(snapshot.connectivity.routes);
      assert.isNull(snapshot.workT3Capacity.sharedSsdAvailableBytes);
      assert.deepEqual(
        snapshot.datasets.map(({ id }) => id),
        ["nas", "photos", "postgres", "work-t3", "executor"]
      );
      assert.isTrue(
        snapshot.datasets.every(
          ({ backup, restore }) =>
            backup.state === "unavailable" && restore.state === "unavailable"
        )
      );
      assert.isTrue(
        snapshot.provenance.sources.every(
          ({ status, observedAt }) =>
            status === "unavailable" && observedAt === null
        )
      );
      assert.isNull(snapshot.deploy.deployedRevision);
      const view = reduceOverviewIncidents(readings, snapshot, 0);
      expect(view.capacity?.buildMarginBytes).toBeNull();
      expect(view.deploy?.state).toBe("unavailable");
    }).pipe(
      Effect.provide(
        OverviewEvidenceLive.pipe(
          Layer.provide(Layer.mergeAll(withConfig(), FileSystem.layerNoop({})))
        )
      )
    )
);

it.effect(
  "distinguishes stale, denied and partial evidence and recovers on the next publication",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(3_600_000_000);
      const fixture = yield* readEvidence.pipe(
        Effect.provide(OverviewEvidenceFixture)
      );
      const payload = yield* encodeEvidence({
        ...fixture,
        provenance: {
          ...fixture.provenance,
          sources: fixture.provenance.sources.map((source) =>
            source.id === "backups"
              ? { ...source, observedAt: null, status: "denied" }
              : source
          ),
        },
      });
      const file = yield* Ref.make<
        Effect.Effect<string, PlatformError.PlatformError>
      >(Effect.succeed(payload));
      yield* Effect.gen(function* () {
        const partial = yield* readEvidence;
        assert.equal(
          partial.provenance.sources.find(({ id }) => id === "backups")?.status,
          "denied"
        );
        assert.equal(
          partial.provenance.sources.find(({ id }) => id === "connectivity")
            ?.status,
          "live"
        );
        assert.deepEqual(partial.workT3Capacity, fixture.workT3Capacity);
        assert.deepEqual(partial.deploy, fixture.deploy);
        assert.equal(
          partial.connectivity.routes.filter(
            ({ strandedProxy }) => strandedProxy
          ).length,
          1
        );
        assert.equal(
          partial.datasets.find(({ id }) => id === "postgres")?.restore.state,
          "suspended-template"
        );
        const view = reduceOverviewIncidents(readings, partial, 3_600_000_000);
        expect(view.capacity?.buildMarginBytes).toBe(20.5 * 1024 ** 3);
        expect(view.deploy?.nextStep).toBe(fixture.deploy.nextStep);
        expect(view.deploy?.lastPassAt).not.toBe(view.deploy?.observedAt);
        expect(view.freshness).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: "backups", state: "denied" }),
            expect.objectContaining({ id: "connectivity", state: "live" }),
            expect.objectContaining({ id: "deploy", state: "live" }),
            expect.objectContaining({ id: "work-t3", state: "live" }),
          ])
        );
        expect(view.incidents).toContainEqual(
          expect.objectContaining({ name: "desktop unreachable" })
        );
        expect(
          view.incidents.filter(
            ({ kind }) => kind === "Backup" || kind === "Restore drill"
          )
        ).toEqual([]);

        yield* TestClock.adjust("3 minutes");
        const stale = yield* readEvidence;
        const connectivity = stale.provenance.sources.find(
          ({ id }) => id === "connectivity"
        );
        assert.equal(connectivity?.status, "stale");
        assert.equal(connectivity?.observedAt, fixture.provenance.generatedAt);
        assert.deepEqual(
          stale.connectivity.routes,
          fixture.connectivity.routes
        );

        yield* Ref.set(file, Effect.succeed("{malformed"));
        const malformed = yield* readEvidence;
        assert.equal(malformed.deploy.state, "unavailable");
        assert.notInclude(yield* encodeEvidence(malformed), "malformed");
        assert.deepEqual(malformed.connectivity, fixture.connectivity);

        yield* Ref.set(
          file,
          Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "readFileString",
              pathOrDescriptor: evidencePath,
            })
          )
        );
        const denied = yield* readEvidence;
        assert.equal(denied.workT3Capacity.state, "denied");
        assert.isTrue(
          denied.provenance.sources.every(({ status }) => status === "denied")
        );
        assert.notInclude(yield* encodeEvidence(denied), evidencePath);

        const recoveredFixture = yield* readEvidence.pipe(
          Effect.provide(OverviewEvidenceFixture)
        );
        const recoveredPayload = yield* encodeEvidence(recoveredFixture);
        yield* Ref.set(file, Effect.succeed(recoveredPayload));
        const recovered = yield* readEvidence;
        assert.deepEqual(recovered, recoveredFixture);
      }).pipe(
        Effect.provide(
          OverviewEvidenceLive.pipe(
            Layer.provide(
              Layer.mergeAll(
                withConfig(evidencePath),
                FileSystem.layerNoop({
                  readFileString: () => Effect.flatten(Ref.get(file)),
                })
              )
            )
          )
        )
      );
    })
);
