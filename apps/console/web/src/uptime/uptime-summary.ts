import type { UptimeService, UptimeStatus } from "@homelab/api/uptime";

type ServiceReading = Pick<
  UptimeService,
  "currentStatus" | "days" | "sloTargetPercent" | "uptimePercent"
>;

const overallStatusOf = (services: readonly ServiceReading[]): UptimeStatus => {
  const statuses = new Set(services.map(({ currentStatus }) => currentStatus));
  if (statuses.has("outage")) {
    return "outage";
  }
  if (statuses.has("degraded")) {
    return "degraded";
  }
  return !statuses.has("unknown") && statuses.has("operational")
    ? "operational"
    : "unknown";
};

export const summarizeServices = (services: readonly ServiceReading[]) => {
  let downtimeMinutes = 0;
  let sampleCount = 0;
  let measuredCount = 0;
  let meetingCount = 0;
  for (const service of services) {
    for (const day of service.days) {
      sampleCount += day.sampleCount;
      downtimeMinutes += day.downtimeMinutes ?? 0;
    }
    if (service.uptimePercent !== null) {
      measuredCount += 1;
      if (service.uptimePercent >= service.sloTargetPercent) {
        meetingCount += 1;
      }
    }
  }
  const observedMinutes = sampleCount * 60;
  return {
    measuredCount,
    meetingCount,
    overallStatus: overallStatusOf(services),
    overallUptimePercent:
      observedMinutes === 0
        ? null
        : ((observedMinutes - downtimeMinutes) / observedMinutes) * 100,
  };
};
