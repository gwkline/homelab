import type { JobInventory } from "@homelab/api/jobs";
import type { DeploymentInventory } from "@homelab/api/workloads";
import { it, expect } from "vitest";

import { healthOf } from "../web/src/overview/overview-health.ts";

const app: DeploymentInventory = {
  conditions: [],
  created: "2026-01-01T00:00:00Z",
  desiredReplicas: 2,
  generation: 1,
  name: "web",
  namespace: "apps",
  observedGeneration: 1,
  readyReplicas: 2,
  strategy: "RollingUpdate",
  uid: "web-id",
};
const run: JobInventory = {
  completionTime: "2026-01-01T00:01:00Z",
  conditions: [],
  created: "2026-01-01T00:00:00Z",
  failed: 1,
  name: "backup",
  namespace: "ops",
  ownerKind: "CronJob",
  ownerName: "backup",
  ownerUid: "schedule-id",
  startTime: null,
  suspend: false,
  uid: "backup-id",
};
const healthy = {
  apps: [app],
  jobs: [],
  machines: [{ name: "server", ready: true }],
};
it("scopes healthy and partial summaries to actual observations", () => {
  expect(healthOf(healthy).title).toMatch(/No problems reported/u);
  expect(healthOf({ ...healthy, machines: null }).title).toMatch(/unknown/u);
  expect(healthOf({ ...healthy, jobs: null }).coverage).toContain(
    "automations"
  );
  expect(healthOf({ apps: [], machines: [], jobs: [] }).title).toBe(
    "No resources observed"
  );
  expect(
    healthOf({ ...healthy, apps: [{ ...app, observedGeneration: 0 }] }).title
  ).toMatch(/unknown/u);
});
it("links each failed machine, partial rollout and latest failed run", () => {
  const health = healthOf({
    apps: [{ ...app, readyReplicas: 1 }],
    jobs: [run],
    machines: [{ name: "agent", ready: false }],
  });
  expect(health.title).toBe("3 items need attention");
  expect(health.findings.map((item) => item.detail)).toEqual([
    "Not ready",
    "1 of 2 instances ready",
    "Latest run failed",
  ]);
  expect(health.findings.map((item) => item.href)).toEqual([
    "/machines/agent",
    "/workloads/apps/Deployment/web?state=uid%3Dweb-id",
    "/jobs/ops/Job/backup?uid=backup-id",
  ]);
});
it("ignores a recovered failure only for the same schedule", () => {
  const success = {
    ...run,
    created: "2026-01-02T00:00:00Z",
    failed: 0,
    succeeded: 1,
    uid: "new",
  };
  expect(healthOf({ ...healthy, jobs: [success, run] }).findings).toHaveLength(
    0
  );
  expect(
    healthOf({ ...healthy, jobs: [run, { ...success, ownerUid: "different" }] })
      .findings
  ).toHaveLength(1);
});

it("keeps missing availability counts unknown and ignores stale failures", () => {
  const unavailable: DeploymentInventory = {
    ...app,
    conditions: [{ status: "False", type: "Available" }],
  };
  const detail = (deployment: DeploymentInventory) =>
    healthOf({ ...healthy, apps: [deployment] }).findings[0]?.detail;
  expect(detail(unavailable)).toBe("Availability below target");
  expect(detail({ ...unavailable, unavailableReplicas: 2 })).toBe(
    "2 instances unavailable"
  );
  expect(
    detail({ ...unavailable, unavailableReplicas: 2, observedGeneration: 0 })
  ).toBe("Waiting for an update");
});
it("separates feeds still loading from feeds that failed", () => {
  const nothing = { apps: null, jobs: null, machines: null };
  const loading = healthOf(nothing, {
    waiting: ["apps", "automations", "machines"],
  });
  expect(loading.title).toBe("Checking for problems");
  expect(loading.coverage).toBe(
    "Waiting for updates from apps, automations, machines"
  );
  const failed = healthOf(
    { ...healthy, apps: null, jobs: null },
    { waiting: ["apps"] }
  );
  expect(failed.title).toBe("Some status is unknown");
  expect(failed.coverage).toBe(
    "Waiting for updates from apps · Updates unavailable for automations"
  );
});

it("leaves the coverage line empty when every source answered", () => {
  expect(healthOf(healthy).coverage).toBe("");
});

it("counts findings from outside the watched resources", () => {
  expect(
    healthOf(healthy, {
      extra: [
        {
          detail: "Pause imports",
          href: "#photos-heading",
          kind: "Photos",
          name: "Media disk",
          unknown: false,
        },
      ],
    }).title
  ).toBe("1 item needs attention");
});
