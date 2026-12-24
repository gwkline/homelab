import { UptimeRpcs } from "@homelab/api/uptime";
import type {
  UptimeDay,
  UptimeService,
  UptimeSnapshot,
  UptimeWindow,
} from "@homelab/api/uptime";
import type { MetricSeries } from "@homelab/domain/metrics";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import type { InstantSample } from "@homelab/victoriametrics/victoriametrics";
import { DateTime, Effect } from "effect";

const HOUR_SECONDS = 3600;
const HOUR_MILLIS = HOUR_SECONDS * 1000;
const DAY_MILLIS = 24 * HOUR_MILLIS;
const SLO = 99.9;

const workloads = [
  {
    desired: "kube_deployment_spec_replicas",
    kind: "Deployment",
    label: "deployment",
    ready: "kube_deployment_status_replicas_available",
  },
  {
    desired: "kube_statefulset_replicas",
    kind: "StatefulSet",
    label: "statefulset",
    ready: "kube_statefulset_status_replicas_ready",
  },
  {
    desired: "kube_daemonset_status_desired_number_scheduled",
    kind: "DaemonSet",
    label: "daemonset",
    ready: "kube_daemonset_status_number_ready",
  },
] as const;

type Workload = (typeof workloads)[number];
type SampleStatus = UptimeService["currentStatus"];
interface Counters {
  count: number;
  degraded: number;
  outage: number;
}

const counters = (): Counters => ({ count: 0, degraded: 0, outage: 0 });

const index = <T extends Pick<MetricSeries, "labels">>(
  series: readonly T[],
  label: string
) => {
  const indexed = new Map<
    string,
    { name: string; namespace: string; item: T }
  >();
  for (const item of series) {
    const { labels } = item;
    const { namespace } = labels;
    const name = labels[label];
    if (!namespace || !name) {
      continue;
    }
    indexed.set(`${namespace}/${name}`, { item, name, namespace });
  }
  return indexed;
};

const historySamples = (series?: MetricSeries) =>
  new Map(series?.samples.map(({ at, value }) => [at, value]));

const statusOf = (desired?: number, ready?: number): SampleStatus => {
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

const uptimeOf = ({ count, outage }: Counters) =>
  count === 0 ? null : ((count - outage) / count) * 100;

const downtimeOf = ({ count, outage }: Counters) =>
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

const historyOf = (
  desired: ReadonlyMap<number, number>,
  ready: ReadonlyMap<number, number> | undefined,
  start: number,
  end: number,
  overall: Counters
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
  overall.count += total.count;
  overall.outage += total.outage;
  return { days, total };
};

interface WorkloadSamples {
  readonly workload: Workload;
  readonly desired: readonly MetricSeries[];
  readonly ready: readonly MetricSeries[];
  readonly desiredNow: readonly InstantSample[];
  readonly readyNow: readonly InstantSample[];
}

const servicesOf = (
  { workload, desired, ready, desiredNow, readyNow }: WorkloadSamples,
  start: number,
  end: number,
  overall: Counters
): UptimeService[] => {
  const observed = index(ready, workload.label);
  const currentDesired = index(desiredNow, workload.label);
  const currentReady = index(readyNow, workload.label);
  const historicalDesired = index(desired, workload.label);
  const known = index<MetricSeries | InstantSample>(
    [...desired, ...desiredNow],
    workload.label
  );
  return [...known].map(([id, entry]) => {
    const wanted = historySamples(historicalDesired.get(id)?.item);
    const available = historySamples(observed.get(id)?.item);
    const { days, total } = historyOf(wanted, available, start, end, overall);
    const latestDesired = currentDesired.get(id)?.item.value;
    const latestReady = currentReady.get(id)?.item.value;
    const budget = total.count * ((100 - SLO) / 100);
    return {
      currentStatus:
        latestDesired === undefined && latestReady === undefined
          ? statusOf(wanted.get(end), available.get(end))
          : statusOf(latestDesired, latestReady),
      days,
      downtimeMinutes: downtimeOf(total),
      errorBudgetRemainingPercent:
        budget === 0 ? null : Math.max(0, (1 - total.outage / budget) * 100),
      id,
      kind: workload.kind,
      name: entry.name,
      namespace: entry.namespace,
      sloTargetPercent: SLO,
      uptimePercent: uptimeOf(total),
    };
  });
};

const priority = (service: UptimeService) => {
  if (service.currentStatus === "outage") {
    return 0;
  }
  if (service.currentStatus === "degraded") {
    return 1;
  }
  return service.uptimePercent !== null && service.uptimePercent < SLO ? 2 : 3;
};

const overallStatusOf = (services: readonly UptimeService[]) => {
  const has = (status: SampleStatus) =>
    services.some((service) => service.currentStatus === status);
  if (has("outage")) {
    return "outage";
  }
  if (has("degraded")) {
    return "degraded";
  }
  return !has("unknown") && has("operational") ? "operational" : "unknown";
};

// A narrow lookback prevents an old observation from filling a scrape gap.
const promql = (metric: string, label: string) =>
  `max by (namespace, ${label}) (last_over_time(${metric}{job="kube-state-metrics"}[2m]))`;

const loadServices = (
  metrics: VictoriaMetrics["Service"],
  start: number,
  end: number
) => {
  const query = (metric: string, label: string) =>
    metrics.querySeriesLabeled({
      endSeconds: end / 1000,
      promql: promql(metric, label),
      startSeconds: start / 1000,
      stepSeconds: HOUR_SECONDS,
    });
  return Effect.forEach(
    workloads,
    (workload) =>
      Effect.all(
        {
          desired: query(workload.desired, workload.label),
          desiredNow: metrics.queryInstantLabeled({
            promql: promql(workload.desired, workload.label),
          }),
          ready: query(workload.ready, workload.label),
          readyNow: metrics.queryInstantLabeled({
            promql: promql(workload.ready, workload.label),
          }),
          workload: Effect.succeed(workload),
        },
        { concurrency: 2 }
      ),
    { concurrency: 3 }
  );
};

export const getUptimeStatus = Effect.fnUntraced(function* (
  windowDays: UptimeWindow = 30
) {
  const metrics = yield* VictoriaMetrics;
  const now = yield* DateTime.now;
  const end =
    Math.floor(DateTime.toEpochMillis(now) / HOUR_MILLIS) * HOUR_MILLIS;
  const today = Math.floor(end / DAY_MILLIS) * DAY_MILLIS;
  const start = today - (windowDays - 1) * DAY_MILLIS;
  const result = yield* loadServices(metrics, start, end).pipe(Effect.option);
  const overall = counters();
  const services =
    result._tag === "Some"
      ? result.value
          .flatMap((samples) => servicesOf(samples, start, end, overall))
          .toSorted(
            (a, b) =>
              priority(a) - priority(b) ||
              a.name.localeCompare(b.name) ||
              a.namespace.localeCompare(b.namespace) ||
              a.kind.localeCompare(b.kind)
          )
      : [];
  return {
    generatedAt: DateTime.formatIso(now),
    metricsAvailable: result._tag === "Some",
    overallStatus: overallStatusOf(services),
    overallUptimePercent: uptimeOf(overall),
    services,
    sloTargetPercent: SLO,
    windowDays,
  } satisfies UptimeSnapshot;
});

export const UptimeRpcHandlers = UptimeRpcs.toLayerHandler(
  "GetUptimeStatus",
  Effect.succeed(({ days }) => getUptimeStatus(days))
);
