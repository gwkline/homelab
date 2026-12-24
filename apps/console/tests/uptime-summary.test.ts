import type { UptimeDay, UptimeService } from "@homelab/api/uptime";
import { expect, it } from "vitest";

import { summarizeServices } from "../web/src/uptime/uptime-summary.ts";

const service = (
  currentStatus: UptimeService["currentStatus"],
  uptimePercent: number | null,
  days: readonly UptimeDay[] = []
) => ({ currentStatus, days, sloTargetPercent: 99.5, uptimePercent });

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
  expect(
    summarizeServices([operational, outage, service("scaled-to-zero", null)])
  ).toEqual({
    measuredCount: 2,
    meetingCount: 1,
    overallStatus: "outage",
    overallUptimePercent: (22 / 24) * 100,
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
      measuredCount: 0,
      meetingCount: 0,
      overallStatus,
      overallUptimePercent: null,
    });
  }
);
