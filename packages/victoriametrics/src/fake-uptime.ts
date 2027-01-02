import type { MetricSeries } from "@homelab/domain/metrics";

import { nowSeconds } from "./fake-clock.ts";
import type { InstantSample, RangeQuery } from "./victoriametrics.ts";

const HOUR = 3600;
const fixtures = [
  {
    desired: 1,
    label: "deployment",
    name: "knowledge-retrieval",
    profile: "incident",
  },
  {
    desired: 2,
    label: "deployment",
    name: "knowledge-embedder",
    profile: "degraded",
  },
  { desired: 1, label: "statefulset", name: "hermes", profile: "recent" },
  {
    desired: 1,
    label: "statefulset",
    name: "victoriametrics",
    profile: "steady",
  },
  {
    desired: 0,
    label: "deployment",
    name: "knowledge-ingest",
    profile: "steady",
  },
  { desired: 3, label: "daemonset", name: "node-exporter", profile: "outage" },
  { desired: 1, label: "deployment", name: "console", profile: "steady" },
  { desired: 1, label: "statefulset", name: "executor", profile: "steady" },
  { desired: 1, label: "statefulset", name: "t3code", profile: "steady" },
  {
    desired: 1,
    label: "statefulset",
    name: "t3code-desktop",
    profile: "outage",
  },
  {
    desired: 1,
    label: "statefulset",
    name: "work-t3code",
    namespace: "work",
    profile: "steady",
  },
  { desired: 1, label: "deployment", name: "grafana", profile: "retired" },
] as const;

const families = [
  {
    desired: "kube_daemonset_status_desired_number_scheduled",
    label: "daemonset",
    ready: "kube_daemonset_status_number_ready",
  },
  {
    desired: "kube_deployment_spec_replicas",
    label: "deployment",
    ready: "kube_deployment_status_replicas_available",
  },
  {
    desired: "kube_statefulset_replicas",
    label: "statefulset",
    ready: "kube_statefulset_status_replicas_ready",
  },
] as const;

const namespaceOf = (fixture: (typeof fixtures)[number]) => {
  if ("namespace" in fixture) {
    return fixture.namespace;
  }
  return fixture.label === "daemonset" ? "kube-system" : "agents";
};

export const uptimeSeries = ({
  endSeconds,
  promql,
  startSeconds,
  stepSeconds,
}: RangeQuery): readonly MetricSeries[] | null => {
  const family = families.find(
    ({ desired, ready }) => promql.includes(desired) || promql.includes(ready)
  );
  if (family === undefined) {
    return null;
  }
  const desiredQuery = promql.includes(family.desired);
  const today = Math.floor(nowSeconds() / (24 * HOUR)) * 24 * HOUR;
  return fixtures
    .filter(({ label }) => label === family.label)
    .map((fixture) => {
      const samples = [];
      for (let at = startSeconds; at <= endSeconds; at += stepSeconds) {
        const hoursAgo = (today - at) / HOUR;
        if (fixture.profile === "retired" && hoursAgo < 5 * 24) {
          continue;
        }
        if (fixture.profile === "recent" && hoursAgo > 18 * 24) {
          continue;
        }
        let value: number = fixture.desired;
        if (!desiredQuery) {
          if (
            (fixture.profile === "incident" &&
              hoursAgo >= 96 &&
              hoursAgo < 100) ||
            (fixture.profile === "outage" && hoursAgo < 2)
          ) {
            value = 0;
          } else if (fixture.profile === "degraded" && hoursAgo < 16) {
            value = 1;
          }
        }
        samples.push({ at: at * 1000, value });
      }
      return {
        labels: {
          [family.label]: fixture.name,
          namespace: namespaceOf(fixture),
        },
        samples,
      };
    });
};

export const uptimeInstant = (
  promql: string
): readonly InstantSample[] | null => {
  const at = nowSeconds();
  return (
    uptimeSeries({
      endSeconds: at,
      promql,
      startSeconds: at,
      stepSeconds: HOUR,
    })?.flatMap(({ labels, samples }) =>
      samples.map(({ value }) => ({ labels, value }))
    ) ?? null
  );
};
