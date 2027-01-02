import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { OverviewEvidenceFixture } from "../server/src/overview-evidence-fixture.ts";
import { OverviewEvidenceSource } from "../server/src/overview-evidence-rpc.ts";
import { reduceOverviewIncidents } from "../web/src/overview/overview-incidents.ts";
import { syncedCredentials } from "./overview-credentials.fixture.ts";

const waiting = { asOf: null, data: null, state: "connecting" } as const;
const readings = {
  batch: waiting,
  credentials: syncedCredentials,
  machines: waiting,
  photos: null,
  workloads: waiting,
};

it.effect("does not treat a fresh poll as a fresh SSD sample", () =>
  Effect.gen(function* () {
    const now = 3_600_000_000;
    yield* TestClock.setTime(now);
    const snapshot = yield* OverviewEvidenceSource.use(({ read }) => read);
    const observedAt = "1970-01-01T00:00:00.000Z";
    const staleSample = reduceOverviewIncidents(
      readings,
      {
        ...snapshot,
        workT3Capacity: { ...snapshot.workT3Capacity, observedAt },
      },
      now
    );
    expect(staleSample.capacity).toMatchObject({
      buildMarginBytes: null,
      observedAt,
      sharedSsdAvailableBytes: null,
    });
    const paused = reduceOverviewIncidents(readings, snapshot, now, {
      evidenceDown: true,
    });
    expect(paused.capacity?.buildMarginBytes).toBeNull();
    expect(paused.deploy?.lastPassAt).toBe(snapshot.deploy.lastPassAt);
    expect(paused.freshness).toContainEqual(
      expect.objectContaining({ id: "work-t3", state: "paused" })
    );
  }).pipe(Effect.provide(OverviewEvidenceFixture))
);
