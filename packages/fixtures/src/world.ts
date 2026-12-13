// The fixture world: a deterministic cluster model assembled from the
// catalog, with generated metric series riding a work-hours rhythm.
// No clock and no Math.random anywhere: two calls give the same world,
// byte for byte.
import {
  ANCHOR_SECONDS,
  HOUR_MS,
  LOG_LINES,
  MACHINES,
  NAMESPACES,
  PODS,
  VOLUMES,
  epochMs,
} from "./catalog.ts";
import { noiseOf } from "./seed.ts";
import type {
  FixtureEvent,
  FixtureMachine,
  FixtureMetricSeries,
  FixtureWorld,
} from "./types.ts";

// The work-hours rhythm the metric series ride: quiet at night, busiest
// early afternoon UTC, the same shape the repo's own dashboards plot.
const workCurve = (atSeconds: number): number => {
  const hour = new Date(atSeconds * 1000).getUTCHours();
  return Math.max(0, Math.sin(((hour - 6) / 24) * 2 * Math.PI));
};

// One CPU series per machine: idle floor, work-hours rise, a spike a
// few times a day, small noise — a shape a real cluster produces.
const cpuSeries = (machine: FixtureMachine, atSeconds: number): number => {
  const bucket = Math.floor(atSeconds / 300);
  const spike =
    noiseOf(`${machine.name}/cpu-spike`, Math.floor(atSeconds / 3600)) > 0.93
      ? machine.cpuCores * 0.28
      : 0;
  const idle = machine.name === "server" ? 3.2 : 1.4;
  const jitter =
    (noiseOf(`${machine.name}/cpu`, bucket) - 0.5) * machine.cpuCores * 0.03;
  const cores =
    idle + machine.cpuCores * 0.22 * workCurve(atSeconds) + spike + jitter;
  return Math.min(machine.cpuCores * 0.97, Math.max(0.05, cores));
};

const memoryGiB = (machine: FixtureMachine, atSeconds: number): number => {
  const bucket = Math.floor(atSeconds / 300);
  const idleGiB = machine.memoryGiB * 0.4;
  const drift = machine.memoryGiB * 0.15 * workCurve(atSeconds * 3);
  const jitter =
    (noiseOf(`${machine.name}/memory`, bucket) - 0.5) *
    machine.memoryGiB *
    0.02;
  return Math.min(
    machine.memoryGiB * 0.95,
    Math.max(0.2, idleGiB + drift + jitter)
  );
};

// Disk percent: the node filesystem's slow creep, a real cluster's trend.
const diskPercent = (
  machine: FixtureMachine,
  atSeconds: number
): number | null => {
  if (machine.disk === null) {
    return null;
  }
  const days = Math.max(0, (atSeconds - ANCHOR_SECONDS) / 86_400);
  const jitter =
    (noiseOf(`${machine.name}/disk`, Math.floor(atSeconds / 300)) - 0.5) * 0.8;
  return Math.min(
    99.5,
    Math.max(1, machine.disk.base + days * machine.disk.creepPerDay + jitter)
  );
};

// The world at one instant, fully deterministic: addressable noise
// needs no seed argument to get wrong.
export const fixtureWorld = (): FixtureWorld => {
  const series: FixtureMetricSeries[] = [];
  const windowStart = epochMs("2026-12-08T10:00:00Z") / 1000;
  for (const machine of MACHINES) {
    const samples: { at: number; value: number }[] = [];
    for (let step = 0; step < 12; step += 1) {
      // One sample per hour: HOUR_MS is milliseconds, and this
      // counter is seconds — mixing them once spread the samples a
      // thousand hours apart.
      const atSeconds = windowStart + step * (HOUR_MS / 1000);
      samples.push({
        at: atSeconds * 1000,
        value: Number(cpuSeries(machine, atSeconds).toFixed(6)),
      });
    }
    series.push({ labels: { node: machine.name }, samples });
  }
  const events: FixtureEvent[] = [
    {
      count: 35,
      involvedObject: { kind: "Pod", name: "crashy" },
      message: "Back-off restarting failed container",
      reason: "BackOff",
      type: "Warning",
    },
  ];
  return {
    events,
    logLines: LOG_LINES,
    machines: MACHINES,
    metricSeries: series,
    namespaces: NAMESPACES,
    pods: PODS,
    volumes: VOLUMES,
  };
};

// The instant the sample series are anchored at, exported for the
// servers that will serve them.
export const FIXTURE_WINDOW_START_MS = epochMs("2026-12-08T10:00:00Z");

export const machineDiskPercent = (
  machine: FixtureMachine,
  atSeconds: number
): number | null => diskPercent(machine, atSeconds);

export const machineMemoryGiB = (
  machine: FixtureMachine,
  atSeconds: number
): number => Number(memoryGiB(machine, atSeconds).toFixed(6));
