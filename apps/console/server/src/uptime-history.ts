import type { UptimeDay, UptimeService } from "@homelab/api/uptime";
import type { MetricSeries } from "@homelab/domain/metrics";
import { DateTime } from "effect";

export const HOUR_SECONDS = 3600;
export const HOUR_MILLIS = HOUR_SECONDS * 1000;
export const DAY_MILLIS = 24 * HOUR_MILLIS;

export type SampleStatus = UptimeService["currentStatus"];
export interface Counters {
  count: number;
  degraded: number;
  outage: number;
}

export const counters = (): Counters => ({ count: 0, degraded: 0, outage: 0 });

export const historySamples = (series?: MetricSeries) =>
  new Map(series?.samples.map(({ at, value }) => [at, value]));

export const statusOf = (desired?: number, ready?: number): SampleStatus => {
  if (
    desired === undefined ||
    ready === undefined ||
    desired < 0 ||
    ready < 0
  ) {
    return "unknown";
  }
  if (desired === 0) {
    return ready === 0 ? "scaled-to-zero" : "unknown";
  }
  if (ready === 0) {
    return "outage";
  }
  return ready < desired ? "degraded" : "operational";
};

export const uptimeOf = ({ count, outage }: Counters) =>
  count === 0 ? null : ((count - outage) / count) * 100;

export const downtimeOf = ({ count, outage }: Counters) =>
  count === 0 ? null : outage * (HOUR_SECONDS / 60);

const dayStatusOf = (tally: Counters): UptimeDay["status"] => {
  if (tally.count === 0) {
    return "no-data";
  }
  if (tally.outage > 0) {
    return "outage";
  }
  return tally.degraded > 0 ? "degraded" : "operational";
};

const summariseDay = (at: number, tally: Counters): UptimeDay => ({
  date: DateTime.formatIsoDateUtc(DateTime.makeUnsafe(at)),
  downtimeMinutes: downtimeOf(tally),
  sampleCount: tally.count,
  status: dayStatusOf(tally),
  uptimePercent: uptimeOf(tally),
});

const addSample = (tally: Counters, status: SampleStatus) => {
  if (status === "unknown" || status === "scaled-to-zero") {
    return;
  }
  tally.count += 1;
  if (status === "outage" || status === "degraded") {
    tally[status] += 1;
  }
};

export const historyOf = (
  desired: ReadonlyMap<number, number>,
  ready: ReadonlyMap<number, number> | undefined,
  start: number,
  end: number
) => {
  const days: UptimeDay[] = [];
  const total = counters();
  for (let day = start; day <= end; day += DAY_MILLIS) {
    const tally = counters();
    for (let at = day; at < day + DAY_MILLIS && at <= end; at += HOUR_MILLIS) {
      const status = statusOf(desired.get(at), ready?.get(at));
      addSample(tally, status);
    }
    days.push(summariseDay(day, tally));
    total.count += tally.count;
    total.outage += tally.outage;
  }
  return { days, total };
};
