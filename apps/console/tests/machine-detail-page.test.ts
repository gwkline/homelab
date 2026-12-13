import { it } from "@effect/vitest";
import type { MachineLoad, PodsWatch } from "@homelab/api/machines";
import { Effect, Layer } from "effect";
import { assert } from "vitest";

import { MachinesClient } from "../web/src/client.ts";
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
      restarts: 0,
      waitingReason: null,
      created: "2026-12-01T00:00:00Z",
    },
  ],
};

const render = (value: MachineLoad) =>
  Effect.gen(function* () {
    const client = yield* machinesClientOf("healthy", {
      load: value,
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
      assert.include(text, "Facts");
      assert.include(text, "fixture-pod");
      assert.include(text, "KubeletReady");
      assert.notInclude(text, "kubelet is posting ready status");
      assert.match(text, /CPU\s*Current:\s*0%/u);
      assert.match(text, /Memory\s*Current:\s*50%/u);
      assert.match(text, /Disk\s*Current:\s*no samples\./u);
      assert.match(text, /DiskCurrent: no samples\.0%50%100%/u);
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
      assert.match(text, /Disk\s*Current:\s*67%/u);
      assert.include(text, "History: metrics query failed.");
      assert.notInclude(text, "History: no samples.");
      assert.match(text, /CPUCurrent: 0%0%50%100%/u);
      assert.match(text, /MemoryCurrent: 50%0%50%100%/u);
      assert.include(text, "fixture-pod");
      assert.include(text, "Facts");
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
