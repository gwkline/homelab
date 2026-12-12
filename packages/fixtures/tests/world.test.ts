// The fixture world's contract: deterministic byte for byte, and each
// named scenario is a state the real cluster has actually been in.
import { describe, expect, it } from "@effect/vitest";

import { scenarioNames, scenarioWorld } from "../src/scenario.ts";
import type { FixtureMachine } from "../src/types.ts";
import { FIXTURE_WINDOW_START_MS, machineDiskPercent } from "../src/world.ts";

const machine = (name: string): FixtureMachine => {
  const found = scenarioWorld("healthy").world.machines.find(
    (candidate) => candidate.name === name
  );
  if (found === undefined) {
    // slop: a fixture lookup that misses is a broken test, not a flow
    throw new Error(`no machine named ${name}`);
  }
  return found;
};

describe("fixture world", () => {
  it("is byte-identical on every call", () => {
    const first = JSON.stringify(scenarioWorld("healthy").world);
    const second = JSON.stringify(scenarioWorld("healthy").world);
    expect(second).toBe(first);
  });

  it("answers every scenario the servers must serve", () => {
    expect(scenarioNames()).toEqual([
      "api-denied",
      "crashloop",
      "disk-full",
      "healthy",
      "metrics-outage",
      "node-down",
    ]);
  });

  it("spaces its samples one hour apart", () => {
    const { world } = scenarioWorld("healthy");
    const series = world.metricSeries.find(
      (candidate) => candidate.labels.node === "server"
    );
    const stamps = series?.samples.map((sample) => sample.at) ?? [];
    const [first] = stamps;
    expect(first).toBe(FIXTURE_WINDOW_START_MS);
    for (let index = 1; index < stamps.length; index += 1) {
      const gap = stamps[index] - (stamps[index - 1] ?? 0);
      expect(gap).toBe(3_600_000);
    }
  });

  it("healthy: five Ready machines and pods that are all Running or done", () => {
    const { world } = scenarioWorld("healthy");
    expect(world.machines).toHaveLength(5);
    expect(world.machines.every((one) => one.ready)).toBe(true);
    for (const pod of world.pods) {
      expect(["Running", "Succeeded"]).toContain(pod.phase);
      expect(pod.waitingReason).toBeNull();
    }
    const build1 = machine("build-1");
    const disk = machineDiskPercent(build1, FIXTURE_WINDOW_START_MS / 1000);
    if (disk === null) {
      // slop: a fixture read that misses is a broken test, not a flow
      throw new Error("build-1 reports no disk in the healthy world");
    }
    expect(disk).toBeLessThan(90);
  });

  it("node-down: the lost machine is NotReady and its pods are gone", () => {
    const { world } = scenarioWorld("node-down");
    const lost = world.machines.find(
      (candidate) => candidate.name === "agent-3"
    );
    expect(lost?.ready).toBe(false);
    expect(world.pods.every((pod) => pod.nodeName !== "agent-3")).toBe(true);
    expect(
      world.events.some(
        (event) => event.reason === "NodeNotReady" && event.type === "Warning"
      )
    ).toBe(true);
  });

  it("crashloop: crashy is mid-loop with restarts and a waiting reason", () => {
    const { world } = scenarioWorld("crashloop");
    const crashy = world.pods.find((pod) => pod.name === "crashy");
    expect(crashy?.phase).toBe("Running");
    expect(crashy?.waitingReason).toBe("CrashLoopBackOff");
    expect((crashy?.restarts ?? 0) > 10).toBe(true);
  });

  it("disk-full: build-1's samples sit above 95 with a DiskPressure event", () => {
    const { world } = scenarioWorld("disk-full");
    const series = world.metricSeries.find(
      (candidate) => candidate.labels.node === "build-1"
    );
    expect(series).toBeDefined();
    expect(series?.samples.every((sample) => sample.value > 95)).toBe(true);
    expect(world.events.some((event) => event.reason === "DiskPressure")).toBe(
      true
    );
  });

  it("metrics-outage changes flags, not the world's data", () => {
    const outage = scenarioWorld("metrics-outage");
    expect(outage.flags.metricsDown).toBe(true);
    expect(outage.flags.kubernetesDown).toBe(false);
    expect(outage.world).toEqual(scenarioWorld("healthy").world);
  });

  it("api-denied flags the k8s refusal and leaves metrics flowing", () => {
    const denied = scenarioWorld("api-denied");
    expect(denied.flags.kubernetesDown).toBe(true);
    expect(denied.flags.metricsDown).toBe(false);
  });
});
