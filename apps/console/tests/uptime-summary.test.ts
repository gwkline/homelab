import type { UptimeDay, UptimeService } from "@homelab/api/uptime";
import { expect, it } from "vitest";

import { summarizeServices } from "../web/src/uptime/uptime-summary.ts";

const service = (
  currentStatus: UptimeService["currentStatus"],
  uptimePercent: number | null,
  days: readonly UptimeDay[] = []
) => ({
  checks: [],
  currentStatus,
  days,
  membership: "current" as const,
  sloTargetPercent: 99.5,
  uptimePercent,
});

it("weights uptime by sampled hours and counts measured services meeting their target", () => {
  const operational = service("operational", 100, [
    {
      date: "2026-12-12",
      downtimeMinutes: 0,
      sampleCount: 20,
      status: "operational",
      uptimePercent: 100,
    },
    {
      date: "2026-12-13",
      downtimeMinutes: null,
      sampleCount: 0,
      status: "no-data",
      uptimePercent: null,
    },
  ]);
  const outage = service("outage", 50, [
    {
      date: "2026-12-13",
      downtimeMinutes: 120,
      sampleCount: 4,
      status: "outage",
      uptimePercent: 50,
    },
  ]);
  const retired = {
    ...service("unknown", 100, operational.days),
    membership: "history" as const,
  };
  expect(
    summarizeServices([
      operational,
      outage,
      service("scaled-to-zero", null),
      retired,
    ])
  ).toEqual({
    failingRouteCount: 0,
    measuredCount: 2,
    meetingCount: 1,
    overallStatus: "outage",
    overallUptimePercent: (22 / 24) * 100,
    unverifiedRouteCount: 0,
  });
});

it.each([
  [[], "unknown"],
  [["scaled-to-zero"], "unknown"],
  [["operational", "scaled-to-zero"], "operational"],
  [["operational", "unknown"], "unknown"],
  [["unknown", "degraded"], "degraded"],
] satisfies [UptimeService["currentStatus"][], string][])(
  "summarizes %j without inventing uptime data",
  (statuses, overallStatus) => {
    expect(
      summarizeServices(statuses.map((status) => service(status, null)))
    ).toEqual({
      failingRouteCount: 0,
      measuredCount: 0,
      meetingCount: 0,
      overallStatus,
      overallUptimePercent: null,
      unverifiedRouteCount: 0,
    });
  }
);
