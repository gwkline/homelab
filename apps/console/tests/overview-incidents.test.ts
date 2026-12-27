import { it } from "@effect/vitest";
import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { OverviewEvidenceFixture } from "../server/src/overview-evidence-fixture.ts";
import { OverviewEvidenceSource } from "../server/src/overview-evidence-rpc.ts";
import { reduceOverviewIncidents } from "../web/src/overview/overview-incidents.ts";
import { notReadyDesktop } from "./overview-machine-reading.fixture.ts";

const now = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-01-02T00:00:00Z"));
const waiting = { asOf: null, data: null, state: "connecting" } as const;
const readings = {
  batch: waiting,
  machines: waiting,
  photos: null,
  workloads: waiting,
};
const fixture = OverviewEvidenceSource.use(({ read }) => read).pipe(
  Effect.provide(OverviewEvidenceFixture)
);

it.effect("keeps the normal readiness finding when every route responds", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(now);
    const evidence = yield* fixture;
    const view = reduceOverviewIncidents(
      {
        ...readings,
        machines: notReadyDesktop(evidence.provenance.generatedAt),
      },
      {
        ...evidence,
        connectivity: {
          ...evidence.connectivity,
          routes: evidence.connectivity.routes.map((route) => ({
            ...route,
            reachable: true,
          })),
        },
      },
      now
    );
    expect(view.incidents.filter(({ kind }) => kind === "Machine")).toEqual([
      expect.objectContaining({ detail: "Not ready", name: "desktop" }),
    ]);
  })
);

it.effect(
  "groups only proven routes and ranks failures above placement and protection warnings",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(now);
      const evidence = yield* fixture;
      const { incidents } = reduceOverviewIncidents(
        {
          ...readings,
          machines: notReadyDesktop(evidence.provenance.generatedAt),
        },
        evidence,
        now
      );
      expect(incidents.filter(({ kind }) => kind === "Machine")).toHaveLength(
        1
      );
      const desktop = incidents.filter(
        ({ name }) => name === "desktop unreachable"
      );
      expect(desktop).toHaveLength(1);
      expect(desktop[0]?.lastSeenAt).toBe("2026-01-01T23:00:00.000Z");
      expect(desktop[0]?.affectedRoutes?.map(({ name }) => name)).toEqual([
        "Media",
        "Workspace",
        "Library",
      ]);
      expect(
        desktop[0]?.affectedRoutes?.find(({ strandedProxy }) => strandedProxy)
      ).toMatchObject({
        backendNode: "server",
        lastSeenAt: "2026-01-01T23:00:00.000Z",
        proxyNode: "desktop",
      });
      expect(incidents.filter(({ kind }) => kind === "Route")).toEqual([
        expect.objectContaining({ name: "Search", severity: "failure" }),
      ]);
      expect(incidents).toContainEqual(
        expect.objectContaining({
          detail: "No node redundancy: 2 replicas on 1 node",
          severity: "warning",
        })
      );
      const firstWarning = incidents.findIndex(
        ({ severity }) => severity === "warning"
      );
      expect(
        incidents
          .slice(0, firstWarning)
          .every(({ severity }) => severity === "failure")
      ).toBe(true);
    })
);

it.effect(
  "retains last-good timestamps across an unavailable transport and clears stale incidents on recovery",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(now);
      const evidence = yield* fixture;
      const lastGoodAt = evidence.provenance.generatedAt;
      const at = (ms: number) =>
        reduceOverviewIncidents(readings, evidence, ms);
      expect(at(now - 180_000)).toEqual(at(now));
      expect(at(now + 180_000)).toEqual(at(now));
      const provenance = {
        ...evidence.provenance,
        generatedAt: "2026-01-02T00:03:00.000Z",
      };
      const stale = reduceOverviewIncidents(
        readings,
        { ...evidence, provenance },
        now
      );
      expect(stale.freshness).toContainEqual(
        expect.objectContaining({
          id: "connectivity",
          lastGoodAt,
          state: "stale",
        })
      );
      expect(stale.incidents).toEqual([]);
      const paused = reduceOverviewIncidents(readings, evidence, now, {
        evidenceDown: true,
      });
      expect(paused.freshness).toContainEqual(
        expect.objectContaining({
          id: "connectivity",
          lastGoodAt,
          state: "paused",
        })
      );
      expect(paused.incidents).toEqual([]);
      const recovered = reduceOverviewIncidents(
        readings,
        {
          ...evidence,
          connectivity: {
            ...evidence.connectivity,
            nodeConditions: evidence.connectivity.nodeConditions.map(
              (node) => ({ ...node, ready: true })
            ),
            routes: evidence.connectivity.routes.map((route) => ({
              ...route,
              reachable: route.name !== "Search",
            })),
          },
          provenance: {
            ...evidence.provenance,
            sources: evidence.provenance.sources.map((source) =>
              source.id === "backups" ? { ...source, status: "denied" } : source
            ),
          },
        },
        now
      );
      expect(recovered.freshness).toContainEqual(
        expect.objectContaining({ id: "connectivity", state: "live" })
      );
      expect(recovered.freshness).toContainEqual(
        expect.objectContaining({ id: "backups", state: "denied" })
      );
      expect(recovered.incidents).not.toContainEqual(
        expect.objectContaining({ name: "desktop unreachable" })
      );
      expect(recovered.incidents).toContainEqual(
        expect.objectContaining({ name: "Search" })
      );
    })
);

it.effect(
  "keeps measured SSD, pod usage, backup, restore and deploy evidence separate",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(now);
      const evidence = yield* fixture;
      const original = reduceOverviewIncidents(readings, evidence, now);
      expect(
        original.incidents.filter(({ name }) => name === "Work T3")
      ).toEqual([]);
      const limit = evidence.workT3Capacity.ephemeralLimitBytes;
      const pressured = reduceOverviewIncidents(
        readings,
        {
          ...evidence,
          workT3Capacity: {
            ...evidence.workT3Capacity,
            ephemeralUsedBytes: limit,
          },
        },
        now
      );
      expect(pressured.incidents).toContainEqual(
        expect.objectContaining({
          detail: "Pod ephemeral storage is at its limit",
          severity: "warning",
        })
      );
      expect(original.deploy).toMatchObject({
        deployedRevision: "47db8af",
        lastPassAt: "2026-01-01T23:00:00.000Z",
        lastPassOutcome: "partial",
        latestGreenMainRevision: "a3e129c",
      });
      const { capacity, datasets, deploy } = reduceOverviewIncidents(
        readings,
        {
          ...evidence,
          deploy: {
            ...evidence.deploy,
            deployedRevision: null,
            lastPassOutcome: "succeeded",
          },
        },
        now
      );
      expect(capacity?.buildMarginBytes).toBe(20.5 * 1024 ** 3);
      expect(capacity?.colocatedPvcClaims).toHaveLength(2);
      expect(capacity).toMatchObject({
        buildStartFloorBytes: 25 * 1024 ** 3,
        lastEvictionCause:
          "Previous pod exceeded 16 GiB local ephemeral storage",
        serverThresholdBytes: 10 * 1024 ** 3,
        sharedSsdAvailableBytes: 45.5 * 1024 ** 3,
      });
      expect(capacity?.ephemeralLimitBytes).toBe(16 * 1024 ** 3);
      expect(capacity?.ephemeralUsedBytes).toBeCloseTo(14.2 * 1024 ** 3, -1);
      expect(datasets.map(({ id }) => id)).toEqual([
        "nas",
        "photos",
        "postgres",
        "work-t3",
        "executor",
      ]);
      expect(datasets.find(({ id }) => id === "postgres")).toMatchObject({
        backup: { state: "ok" },
        restore: { lastVerifiedAt: null, state: "suspended-template" },
      });
      const later = reduceOverviewIncidents(
        readings,
        evidence,
        now + 7 * 60 * 60 * 1000
      );
      expect(
        later.datasets.find(({ id }) => id === "postgres")?.backup.state
      ).toBe("ok");
      const overdue = reduceOverviewIncidents(
        readings,
        evidence,
        now + 25 * 60 * 60 * 1000
      );
      expect(
        overdue.datasets.find(({ id }) => id === "postgres")?.backup.state
      ).toBe("overdue");
      const daily = {
        ...evidence,
        datasets: evidence.datasets.map((dataset) => ({
          ...dataset,
          cadenceHours: 24,
        })),
      };
      const drills = reduceOverviewIncidents(readings, daily, now + 86_400_000);
      expect(drills.datasets.find(({ id }) => id === "nas")).toMatchObject({
        backup: { state: "overdue" },
        restore: {
          lastVerifiedAt: "2025-12-31T00:00:00.000Z",
          state: "verified",
        },
      });
      expect(deploy).toMatchObject({
        deployedRevision: null,
        lastPassOutcome: "succeeded",
        latestGreenMainRevision: evidence.deploy.latestGreenMainRevision,
      });
      expect(deploy?.deferredWorkloads).toEqual([
        { name: "media", namespace: "demo", reason: "Target node offline" },
      ]);
    })
);

it("does not treat missing data as all workloads down", () => {
  const unknown = reduceOverviewIncidents(readings, null, now, {
    evidenceDown: true,
  });
  expect(unknown.capacity).toBeNull();
  expect(unknown.incidents).toEqual([]);
  expect(unknown.freshness).toContainEqual(
    expect.objectContaining({ id: "overview", state: "unavailable" })
  );
});
