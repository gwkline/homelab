import type { SeriesPoint } from "@homelab/domain/series";
import { Effect, Layer } from "effect";

import { MetricsError } from "./errors.ts";
import { VictoriaMetrics } from "./victoriametrics.ts";

// Deterministic metrics for tests, Plays, and the fixture console. The
// series are seeded and plausible — a daily rhythm, a spike now and
// then, small noise, disk that creeps — because a sine wave that peaks
// at 219% of capacity makes the product look broken and hides real
// rendering bugs. Every value comes from a pure hash of (machine,
// family, time bucket), so any window of any query returns the same
// series no matter when it runs, with no stored state.

// A 32-bit integer hash to [0, 1). Pure, seeded, no Math.random.
const noise = (seed: number, bucket: number): number => {
  let h = (seed ^ Math.imul(bucket, 0x9e37_79b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85eb_ca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2_ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4_294_967_296;
};

const seedOf = (name: string, family: string): number => {
  let h = 0x811c_9dc5;
  for (const ch of `${name}/${family}`) {
    h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 0x0100_0193);
  }
  return h >>> 0;
};

// The work-hours curve: quiet at night, busiest early afternoon UTC.
const workCurve = (atSeconds: number): number => {
  const hour =
    new Date(atSeconds * 1000).getUTCHours() + (atSeconds % 900) / 3600;
  return Math.max(0, Math.sin(((hour - 6) / 24) * 2 * Math.PI));
};

// One machine's load profile. Capacities match the k8s package's
// machineFixture by hand; the values stay within them.
export interface LoadProfile {
  readonly name: string;
  readonly cpuCores: number;
  readonly memoryGiB: number;
  readonly cpuIdleCores: number;
  readonly cpuWorkCores: number;
  readonly memoryIdleGiB: number;
  readonly memoryDriftGiB: number;
  // Disk percent of the node filesystem; null means the node has no
  // PersistentVolumeClaim, so kubelet_volume_stats has nothing for it.
  readonly disk: { readonly base: number; readonly creep: number } | null;
}

export const loadProfiles: readonly LoadProfile[] = [
  {
    cpuCores: 32,
    cpuIdleCores: 3.2,
    cpuWorkCores: 7.5,
    disk: { base: 58, creep: 0.05 },
    memoryDriftGiB: 4,
    memoryGiB: 64,
    memoryIdleGiB: 33,
    name: "server",
  },
  {
    // Cordoned: whatever was running drains, nothing new lands.
    cpuCores: 16,
    cpuIdleCores: 0.9,
    cpuWorkCores: 0.6,
    disk: { base: 71, creep: 0.02 },
    memoryDriftGiB: 1.5,
    memoryGiB: 32,
    memoryIdleGiB: 9,
    name: "agent-1",
  },
  {
    // The busy one: working hours push it past three quarters.
    cpuCores: 16,
    cpuIdleCores: 4.5,
    cpuWorkCores: 7.8,
    disk: { base: 46, creep: 0.03 },
    memoryDriftGiB: 3,
    memoryGiB: 32,
    memoryIdleGiB: 17,
    name: "agent-2",
  },
  {
    // NotReady, and no PVC: kubelet_volume_stats never answers for it.
    cpuCores: 8,
    cpuIdleCores: 0.7,
    cpuWorkCores: 0.2,
    disk: null,
    memoryDriftGiB: 0.5,
    memoryGiB: 16,
    memoryIdleGiB: 3.5,
    name: "agent-3",
  },
  {
    // The builder: a disk filling toward the eviction threshold.
    cpuCores: 16,
    cpuIdleCores: 2.4,
    cpuWorkCores: 5.5,
    disk: { base: 88.5, creep: 0.06 },
    memoryDriftGiB: 5,
    memoryGiB: 32,
    memoryIdleGiB: 12,
    name: "build-1",
  },
];

const profileOf = (name: string): LoadProfile | undefined =>
  loadProfiles.find((profile) => profile.name === name);

// CPU cores in use at a moment: idle floor, work-hours rise, a spike a
// few times a day, small noise.
const cpuCoresAt = (profile: LoadProfile, atSeconds: number): number => {
  const bucket = Math.floor(atSeconds / 300);
  const spikeSeed = seedOf(profile.name, "cpu-spike");
  const spike =
    noise(spikeSeed, Math.floor(atSeconds / 3600)) > 0.93
      ? profile.cpuCores * 0.28
      : 0;
  const jitter =
    (noise(seedOf(profile.name, "cpu"), bucket) - 0.5) *
    profile.cpuCores *
    0.03;
  const cores =
    profile.cpuIdleCores +
    profile.cpuWorkCores * workCurve(atSeconds) +
    spike +
    jitter;
  return Math.min(profile.cpuCores * 0.97, Math.max(0.05, cores));
};

// Memory in use: idle floor, one slow daily drift, small noise.
const memoryGiBAt = (profile: LoadProfile, atSeconds: number): number => {
  const bucket = Math.floor(atSeconds / 300);
  const hour = new Date(atSeconds * 1000).getUTCHours();
  const drift = profile.memoryDriftGiB * workCurve(atSeconds * 3 + hour * 3600);
  const jitter =
    (noise(seedOf(profile.name, "memory"), bucket) - 0.5) *
    profile.memoryGiB *
    0.02;
  return Math.min(
    profile.memoryGiB * 0.95,
    Math.max(0.2, profile.memoryIdleGiB + drift + jitter)
  );
};

// When the fixture machines were created; disk creeps from there, so
// a builder weeks in shows a nearly full filesystem.
const ANCHOR_SECONDS = new Date("2026-11-01T09:00:00Z").getTime() / 1000;

// Disk percent of the node filesystem: a base that creeps up about a
// little every day since the machines were created, with small noise.
// Only for nodes with a claim; the creep is percent per day.
const diskPercentAt = (profile: LoadProfile, atSeconds: number): number => {
  const bucket = Math.floor(atSeconds / 300);
  const creep = profile.disk?.creep ?? 0;
  const days = Math.max(0, (atSeconds - ANCHOR_SECONDS) / 86_400);
  const jitter = (noise(seedOf(profile.name, "disk"), bucket) - 0.5) * 0.8;
  const withinDay = creep * ((atSeconds % 86_400) / 86_400);
  return Math.min(
    99.5,
    Math.max(1, (profile.disk?.base ?? 0) + days * creep + withinDay + jitter)
  );
};

const familyOf = (promql: string): "cpu" | "memory" | "disk" | null => {
  if (promql.includes("container_cpu_usage_seconds_total")) {
    return "cpu";
  }
  if (promql.includes("container_memory_working_set_bytes")) {
    return "memory";
  }
  if (promql.includes("kubelet_volume_stats")) {
    return "disk";
  }
  return null;
};

// The machine a per-machine query filters to, by its node="" label.
const machineOf = (promql: string): string | null =>
  /node="(?<name>[^"]+)"/u.exec(promql)?.groups?.name ?? null;

// slop: a fixture stamps its instant queries from the wall clock
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

const sampleOf = (
  profile: LoadProfile,
  family: "cpu" | "memory" | "disk",
  atSeconds: number
): number => {
  if (family === "cpu") {
    return cpuCoresAt(profile, atSeconds);
  }
  if (family === "memory") {
    return memoryGiBAt(profile, atSeconds) * 1_073_741_824;
  }
  return diskPercentAt(profile, atSeconds);
};

const seriesOf = (
  profile: LoadProfile,
  family: "cpu" | "memory" | "disk",
  startSeconds: number,
  endSeconds: number,
  stepSeconds: number
): readonly SeriesPoint[] => {
  const points: SeriesPoint[] = [];
  for (let at = startSeconds; at <= endSeconds; at += stepSeconds) {
    points.push({ at: at * 1000, value: sampleOf(profile, family, at) });
  }
  return points;
};

// The fixture boundary: every query answers from the seeded profiles,
// so the console renders a cluster that looks like a cluster.
export const VictoriaMetricsFake = Layer.succeed(VictoriaMetrics)(
  VictoriaMetrics.of({
    queryInstant: ({ promql }) => {
      const family = familyOf(promql);
      const machine = machineOf(promql);
      const profile = machine === null ? undefined : profileOf(machine);
      if (family === null || profile === undefined) {
        return Effect.succeed(null);
      }
      return Effect.succeed(sampleOf(profile, family, nowSeconds()));
    },
    // The same grouped shape the real boundary returns for by (node)
    // queries, so the fold's label-based merge runs identically in
    // tests and against the cluster. A node with no PVC simply has no
    // disk series, exactly like the real kubelet metrics.
    queryInstantLabeled: ({ promql }) => {
      const family = familyOf(promql);
      if (family === null) {
        return Effect.succeed([]);
      }
      const at = nowSeconds();
      return Effect.succeed(
        loadProfiles.flatMap((profile) => {
          if (family === "disk" && profile.disk === null) {
            return [];
          }
          return [
            {
              labels: { node: profile.name },
              value: sampleOf(profile, family, at),
            },
          ];
        })
      );
    },
    querySeries: ({ promql, startSeconds, endSeconds, stepSeconds }) => {
      const family = familyOf(promql);
      const machine = machineOf(promql);
      const profile = machine === null ? undefined : profileOf(machine);
      if (family === null || profile === undefined) {
        return Effect.succeed([]);
      }
      return Effect.succeed(
        seriesOf(profile, family, startSeconds, endSeconds, stepSeconds)
      );
    },
  })
);

// The degraded boundary: metrics down, the rest of the panel still works.
export const VictoriaMetricsDown = Layer.succeed(VictoriaMetrics)(
  VictoriaMetrics.of({
    queryInstant: () =>
      Effect.fail(
        new MetricsError({
          kind: "query",
          message: "fixture: victoria-metrics unreachable",
          status: 0,
        })
      ),
    queryInstantLabeled: () =>
      Effect.fail(
        new MetricsError({
          kind: "query",
          message: "fixture: victoria-metrics unreachable",
          status: 0,
        })
      ),
    querySeries: () =>
      Effect.fail(
        new MetricsError({
          kind: "query",
          message: "fixture: victoria-metrics unreachable",
          status: 0,
        })
      ),
  })
);
