import { checksFor, reachabilityVerdict } from "@homelab/api/reachability";
import { expectedServices, serviceId } from "@homelab/api/service-identity";
import { UptimeRpcs } from "@homelab/api/uptime";
import type {
  UptimeService,
  UptimeSnapshot,
  UptimeWindow,
} from "@homelab/api/uptime";
import type { MetricSeries } from "@homelab/domain/metrics";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import type { InstantSample } from "@homelab/victoriametrics/victoriametrics";
import { DateTime, Effect } from "effect";

import { evidenceFor, ReachabilityStore } from "./reachability-store.ts";
import type { LatestProbes } from "./reachability-store.ts";
import {
  counters,
  DAY_MILLIS,
  downtimeOf,
  historyOf,
  historySamples,
  HOUR_MILLIS,
  HOUR_SECONDS,
  statusOf,
  uptimeOf,
} from "./uptime-history.ts";
import type { Counters, SampleStatus } from "./uptime-history.ts";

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
  now: number,
  probes: LatestProbes | null
): { service: UptimeService; total: Counters }[] => {
  const observed = index(ready, workload.label);
  const currentDesired = index(desiredNow, workload.label);
  const currentReady = index(readyNow, workload.label);
  const historicalDesired = index(desired, workload.label);
  const expected = expectedServices
    .filter(({ kind }) => kind === workload.kind)
    .map(
      ({ name, namespace }): [string, { name: string; namespace: string }] => [
        `${namespace}/${name}`,
        { name, namespace },
      ]
    );
  const known = new Map<string, { name: string; namespace: string }>([
    ...expected,
    ...index<MetricSeries | InstantSample>(
      [...desired, ...desiredNow],
      workload.label
    ),
  ]);
  const expectedKeys = new Set(expected.map(([key]) => key));
  return [...known].map(([key, { name, namespace }]) => {
    const wanted = historySamples(historicalDesired.get(key)?.item);
    const available = historySamples(observed.get(key)?.item);
    const { days, total } = historyOf(wanted, available, start, end);
    const latestDesired = currentDesired.get(key)?.item.value;
    const latestReady = currentReady.get(key)?.item.value;
    const reported = latestDesired !== undefined || latestReady !== undefined;
    const lastSample = Math.max(...wanted.keys(), ...available.keys());
    const seenAt = reported ? now : lastSample;
    const identity = { kind: workload.kind, name, namespace };
    const id = serviceId(identity);
    const budget = total.count * ((100 - SLO) / 100);
    return {
      service: {
        checks: checksFor(identity).map((check) =>
          evidenceFor(check, probes, now)
        ),
        currentStatus: statusOf(latestDesired, latestReady),
        days,
        downtimeMinutes: downtimeOf(total),
        errorBudgetRemainingPercent:
          budget === 0 ? null : Math.max(0, (1 - total.outage / budget) * 100),
        id,
        kind: workload.kind,
        lastObservedAt: Number.isFinite(seenAt)
          ? DateTime.formatIso(DateTime.makeUnsafe(seenAt))
          : null,
        membership: reported || expectedKeys.has(key) ? "current" : "history",
        name,
        namespace,
        sloTargetPercent: SLO,
        uptimePercent: uptimeOf(total),
      },
      total,
    };
  });
};

const priority = (service: UptimeService) => {
  if (service.currentStatus === "outage") {
    return 0;
  }
  const failingRoute = service.checks.some(({ state }) => {
    const verdict = reachabilityVerdict(service.currentStatus, state);
    return verdict === "route-failing" || verdict === "backend-unready";
  });
  if (service.currentStatus === "degraded" || failingRoute) {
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
  const store = yield* ReachabilityStore;
  const probes = yield* store.latest.pipe(Effect.orElseSucceed(() => null));
  // With metrics unreadable the expected workloads still list, as unknown.
  const samples =
    result._tag === "Some"
      ? result.value
      : workloads.map((workload) => ({
          desired: [],
          desiredNow: [],
          ready: [],
          readyNow: [],
          workload,
        }));
  const measured = samples.flatMap((entry) =>
    servicesOf(entry, start, end, DateTime.toEpochMillis(now), probes)
  );
  const overall = counters();
  for (const { service, total } of measured) {
    if (service.membership === "current") {
      overall.count += total.count;
      overall.outage += total.outage;
    }
  }
  const services = measured
    .map(({ service }) => service)
    .toSorted(
      (a, b) =>
        priority(a) - priority(b) ||
        a.name.localeCompare(b.name) ||
        a.namespace.localeCompare(b.namespace) ||
        a.kind.localeCompare(b.kind)
    );
  return {
    generatedAt: DateTime.formatIso(now),
    metricsAvailable: result._tag === "Some",
    overallStatus: overallStatusOf(
      services.filter(({ membership }) => membership === "current")
    ),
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
