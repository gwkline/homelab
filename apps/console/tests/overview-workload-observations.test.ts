import type { WorkloadsWatch } from "@homelab/api/workloads";
import { DateTime } from "effect";
import { expect, it } from "vitest";

import { reduceOverviewIncidents } from "../web/src/overview/overview-incidents.ts";
import { syncedCredentials } from "./overview-credentials.fixture.ts";

const now = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-01-02T00:00:00Z"));
const waiting = { asOf: null, data: null, state: "connecting" } as const;
const readings = {
  batch: waiting,
  credentials: syncedCredentials,
  machines: waiting,
  photos: null,
  workloads: waiting,
};

it.each([
  [null, "waiting"],
  [{ state: "denied" }, "denied"],
  [{ state: "unavailable" }, "unavailable"],
  [{ state: "unknown" }, "unavailable"],
  [{ observedAt: 1, state: "stale" }, "stale"],
  [
    {
      availableBytes: 10,
      capacityBytes: 20,
      observedAt: 1,
      state: "available",
    },
    "live",
  ],
] as const)("reports Photos evidence %j as %s", (photos, state) => {
  const view = reduceOverviewIncidents({ ...readings, photos }, null, now);
  expect(view.freshness.find(({ id }) => id === "photos")?.state).toBe(state);
});

const observedAt = "2026-01-02T00:00:00.000Z";
const deployment = {
  conditions: [],
  created: observedAt,
  desiredReplicas: 2,
  generation: 1,
  name: "archive",
  namespace: "demo",
  readyReplicas: 0,
  strategy: "RollingUpdate",
} as const;
const workloads: WorkloadsWatch = {
  deploymentStatus: "live",
  deployments: [deployment],
  lastUpdatedAt: observedAt,
  pods: [],
  podsStatus: "live",
  replicaSets: [],
  replicaSetsStatus: "live",
  since: null,
  status: "live",
};

it("distinguishes a confirmed workload outage from last-good data on a paused watch", () => {
  const view = {
    ...readings,
    workloads: { asOf: observedAt, data: workloads, state: "live" },
  } as const;
  const down = reduceOverviewIncidents(view, null, now);
  expect(down.incidents).toContainEqual(
    expect.objectContaining({
      kind: "App",
      name: "demo/archive",
      severity: "failure",
    })
  );
  const paused = reduceOverviewIncidents(
    {
      ...view,
      workloads: { ...view.workloads, state: "down" },
    },
    null,
    now + 180_000
  );
  expect(paused.freshness).toContainEqual({
    id: "apps",
    label: "Apps",
    lastGoodAt: observedAt,
    state: "paused",
  });
  expect(paused.incidents).toEqual([]);
  expect(paused.actionableCount).toBe(0);
  const restored = reduceOverviewIncidents(
    {
      ...view,
      workloads: {
        ...view.workloads,
        asOf: "2026-01-02T00:03:00.000Z",
        data: {
          ...workloads,
          deployments: [{ ...deployment, readyReplicas: 2 }],
        },
      },
    },
    null,
    now + 180_000
  );
  expect(restored.states.apps).toBe("live");
  expect(restored.apps?.[0]?.readyReplicas).toBe(2);
  expect(restored.incidents).toEqual([]);
  expect(restored.actionableCount).toBe(0);
});
