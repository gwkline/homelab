import { UptimeRpcs } from "@homelab/api/uptime";
import type {
  UptimeDay,
  UptimeService,
  UptimeSnapshot,
  UptimeWindow,
} from "@homelab/api/uptime";
import type { MetricSeries } from "@homelab/domain/metrics";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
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

const index = (series: readonly MetricSeries[], label: string) => {
  const indexed = new Map<
    string,
    { name: string; namespace: string; values: Map<number, number> }
  >();
  for (const { labels, samples } of series) {
    const { namespace } = labels;
    const name = labels[label];
    if (!namespace || !name) {
      continue;
    }
    indexed.set(`${namespace}/${name}`, {
      name,
      namespace,
      values: new Map(samples.map(({ at, value }) => [at, value])),
    });
  }
  return indexed;
};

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

const servicesOf = (
  workload: Workload,
  desiredSeries: readonly MetricSeries[],
  readySeries: readonly MetricSeries[],
  start: number,
  end: number,
  overall: Counters
): UptimeService[] => {
  const ready = index(readySeries, workload.label);
  return [...index(desiredSeries, workload.label)].map(([id, entry]) => {
    const observed = ready.get(id)?.values;
    const { days, total } = historyOf(
      entry.values,
      observed,
      start,
      end,
      overall
    );
    const budget = total.count * ((100 - SLO) / 100);
    return {
      currentStatus: statusOf(entry.values.get(end), observed?.get(end)),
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

const loadServices = (
  metrics: VictoriaMetrics["Service"],
  start: number,
  end: number
) => {
  // A narrow lookback prevents an old observation from filling a scrape gap.
  const query = (metric: string, label: string) =>
    metrics.querySeriesLabeled({
      endSeconds: end / 1000,
      promql: `max by (namespace, ${label}) (last_over_time(${metric}{job="kube-state-metrics"}[2m]))`,
      startSeconds: start / 1000,
      stepSeconds: HOUR_SECONDS,
    });
  return Effect.forEach(
    workloads,
    (workload) =>
      Effect.all(
        {
          desired: query(workload.desired, workload.label),
          ready: query(workload.ready, workload.label),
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
          .flatMap(({ workload, desired, ready }) =>
            servicesOf(workload, desired, ready, start, end, overall)
          )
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
