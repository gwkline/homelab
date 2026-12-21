import { it } from "@effect/vitest";
import type { MachineLoad, PodsWatch } from "@homelab/api/machines";
import type { Machine } from "@homelab/domain/machine";
import { Effect, Layer } from "effect";
import { assert } from "vitest";

import { MachinesClient } from "../web/src/client.ts";
import { pointsInRange } from "../web/src/machines/machine-page-def.ts";
import { MachinePageLive } from "../web/src/machines/machine-page.ts";
import { mountPage } from "../web/test/harness/mount-page.ts";
import { machinesClientOf } from "./support/machines-scenario.ts";

const point = (value: number) => [{ at: 1_700_000_000_000, value }];
const load: MachineLoad = {
  cpu: { _tag: "ok", value: 0 },
  memory: { _tag: "ok", value: 50 },
  disk: { _tag: "no-samples" },
  cpuHistory: { _tag: "ok", points: point(0) },
  memoryHistory: { _tag: "ok", points: point(1024) },
  diskHistory: { _tag: "ok", points: point(67) },
};
const pods: PodsWatch = {
  lastUpdatedAt: null,
  since: null,
  status: "live",
  pods: [
    {
      name: "fixture-pod",
      namespace: "default",
      nodeName: "server",
      phase: "Running",
      readyContainers: 0,
      totalContainers: 1,
      restarts: 0,
      waitingReason: "CrashLoopBackOff",
      created: "2026-12-01T00:00:00Z",
    },
  ],
};

const render = (
  value: MachineLoad,
  machineOverrides?: Readonly<Record<string, Partial<Machine>>>
) =>
  Effect.gen(function* () {
    const client = yield* machinesClientOf("healthy", {
      load: value,
      ...(machineOverrides === undefined ? {} : { machineOverrides }),
      status: "permission-denied",
      pods,
    });
    return yield* mountPage({
      clients: Layer.succeed(MachinesClient, client),
      page: MachinePageLive,
      props: { machine: "server" },
    });
  });

it.effect(
  "renders independent current and history states alongside decoded conditions and retained facts",
  () =>
    Effect.gen(function* () {
      const text = yield* render(load);
      assert.include(text, "permission denied");
      assert.include(text, "Machine details");
      assert.include(text, "fixture-pod");
      assert.include(text, "Keeps restarting after exiting");
      assert.include(text, "Needs attention · 1");
      assert.notInclude(text, "CrashLoopBackOff");
      assert.include(text, "KubeletReady");
      assert.notInclude(text, "kubelet is posting ready status");
      assert.match(text, /CPU\s*Current:\s*0%/u);
      assert.match(text, /Memory\s*Current:\s*50%/u);
      assert.match(text, /Fullest volume\s*Current:\s*no samples\./u);
      assert.match(text, /Fullest volumeCurrent: no samples\.0%50%100%/u);
    })
);

it.effect(
  "machine detail keeps valid sibling facts and safely shows partial conditions",
  () =>
    Effect.gen(function* () {
      const text = yield* render(load, {
        server: {
          created: "malformed creation timestamp",
          internalIp: null,
          kubeletVersion: "",
          conditions: [
            {
              lastTransitionTime: "malformed timestamp",
              reason: "KubeletNotReady",
              status: "False",
              type: "Ready",
            },
          ],
        },
      });
      assert.include(text, "Some optional machine data is unavailable");
      assert.include(text, "Address");
      assert.include(text, "Unavailable (Unknown)");
      assert.include(text, "Cores");
      assert.include(text, "Memory");
      assert.include(text, "KubeletNotReady");
      assert.include(text, "Memory not reported");
      assert.notInclude(text, "Memory OK");
      assert.include(text, "Transition time unavailable");
      assert.notInclude(text, "Invalid Date");
      assert.include(text, "1h");
      assert.include(text, "6h");
      assert.include(text, "24h");
      assert.include(text, "Fullest volume");
    })
);

it.effect(
  "distinguishes a failed disk history from absent samples while keeping its instant and other charts",
  () =>
    Effect.gen(function* () {
      const text = yield* render({
        ...load,
        disk: { _tag: "ok", value: 67 },
        diskHistory: { _tag: "failed" },
      });
      assert.match(text, /Fullest volume\s*Current:\s*67%/u);
      assert.include(text, "History: metrics query failed.");
      assert.notInclude(text, "History: no samples.");
      assert.match(text, /CPUCurrent: 0%0%50%100%/u);
      assert.match(text, /MemoryCurrent: 50%0%50%100%/u);
      assert.include(text, "fixture-pod");
      assert.include(text, "Machine details");
    })
);

it.effect("labels an empty history separately from a failed query", () =>
  Effect.gen(function* () {
    const text = yield* render({
      ...load,
      diskHistory: { _tag: "no-samples" },
    });
    assert.include(text, "History: no samples.");
    assert.notInclude(text, "History: metrics query failed.");
  })
);

it("selects supported history ranges in chronological order with inclusive bounds", () => {
  const points = [
    { at: 10_000, value: 0 },
    { at: 3_610_000, value: 3 },
    { at: 3_609_999, value: 2 },
    { at: 9999, value: 9 },
  ];
  assert.deepEqual(pointsInRange(points, 3_610_000, "1h"), [
    { at: 10_000, value: 0 },
    { at: 3_609_999, value: 2 },
    { at: 3_610_000, value: 3 },
  ]);
  assert.deepEqual(pointsInRange([], 3_610_000, "6h"), []);
  assert.deepEqual(pointsInRange(points, 3_610_000, "24h"), [
    { at: 9999, value: 9 },
    { at: 10_000, value: 0 },
    { at: 3_609_999, value: 2 },
    { at: 3_610_000, value: 3 },
  ]);
});

it.effect(
  "keeps missing time visible even when every series stops together",
  () =>
    Effect.gen(function* () {
      const delayed = yield* render({ ...load, queriedAt: 1_700_000_600_000 });
      assert.equal(delayed.match(/Missing the last 10 min/gu)?.length, 3);
      assert.include(delayed, "Peak 67%");
      const expired = yield* render({ ...load, queriedAt: 1_700_086_401_000 });
      assert.equal(
        expired.match(/History: no samples in this range/gu)?.length,
        3
      );
      assert.notInclude(expired, "Last sample");
      assert.include(expired, "Current: 50%");
    })
);

it.effect("puts low disk space ahead of unknown and clear checks", () =>
  Effect.gen(function* () {
    const text = yield* render(load, {
      server: {
        conditions: [
          { type: "Ready", status: "True" },
          { type: "MemoryPressure", status: "Unknown" },
          { type: "DiskPressure", status: "True" },
        ],
      },
    });
    assert.include(text, "Health checksLow disk spaceMemory unknown");
    assert.include(text, "Network not reported");
    assert.notInclude(text, "Disk space OK");
  })
);
