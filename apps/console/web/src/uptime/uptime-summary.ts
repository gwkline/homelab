import { reachabilityVerdict } from "@homelab/api/reachability";
import type { UptimeService, UptimeStatus } from "@homelab/api/uptime";

type ServiceReading = Pick<
  UptimeService,
  | "checks"
  | "currentStatus"
  | "days"
  | "membership"
  | "sloTargetPercent"
  | "uptimePercent"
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

export const summarizeServices = (readings: readonly ServiceReading[]) => {
  const services = readings.filter(
    ({ membership }) => membership === "current"
  );
  let failingRouteCount = 0;
  let unverifiedRouteCount = 0;
  for (const { checks, currentStatus } of services) {
    for (const { state } of checks) {
      const verdict = reachabilityVerdict(currentStatus, state);
      if (verdict === "route-failing" || verdict === "backend-unready") {
        failingRouteCount += 1;
      } else if (verdict === "unverified" || verdict === "auth-required") {
        unverifiedRouteCount += 1;
      }
    }
  }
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
    failingRouteCount,
    measuredCount,
    meetingCount,
    overallStatus: overallStatusOf(services),
    overallUptimePercent:
      observedMinutes === 0
        ? null
        : ((observedMinutes - downtimeMinutes) / observedMinutes) * 100,
    unverifiedRouteCount,
  };
};
