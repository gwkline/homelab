// The fold is the panel's one copy of Kubernetes state; these tests pin
// its contract: SYNC replaces everything (and keeps every pod per
// machine), single events upsert or remove, and rows never bleed across
// machines.
import { it } from "@effect/vitest";
import type { PodSummary } from "@homelab/domain/pod";
import type { NodeEvent, PodEvent } from "@homelab/k8s/errors";
import { KubernetesFake } from "@homelab/k8s/fake";
import { VictoriaMetricsFake } from "@homelab/victoriametrics/fake";
import { Effect, Layer, Option, Stream } from "effect";
import { assert } from "vitest";

import {
  foldMachines,
  foldPods,
  podKey,
  podsOnMachine,
} from "../server/src/machines-folds.ts";
import { MachinesState } from "../server/src/machines-state.ts";

// Stream.runHead answers in an Option; a test that needs the value
// fails through the Effect error channel on None instead of silently
// skipping its assertions.
const expectSome = <A>(option: Option.Option<A>): Effect.Effect<A, string> =>
  Option.match(option, {
    onNone: () => Effect.fail("expected Some from the stream"),
    onSome: (value) => Effect.succeed(value),
  });

const machine = (name: string) => ({
  name,
  roles: ["agent"],
  internalIp: `10.0.0.${name === "server" ? 10 : 11}`,
  created: "2026-11-01T09:00:00Z",
  ready: true,
  cordoned: false,
  conditions: [{ status: "True" as const, type: "Ready" }],
  arch: "amd64",
  os: "Ubuntu 24.04.1 LTS",
  kubeletVersion: "v1.36.4+k3s1",
  kernelVersion: "6.8.0-49-generic",
  cpuCores: 32,
  memoryBytes: 68_719_476_736,
  podCapacity: 110,
});

const pod = (name: string, node: string): PodSummary => ({
  name,
  namespace: "sandbox",
  nodeName: node,
  phase: "Running",
  readyContainers: 1,
  totalContainers: 1,
  restarts: 0,
  waitingReason: null,
  created: "2026-12-01T08:00:00Z",
});

it("machines SYNC replaces state; an event upserts; DELETED removes", () => {
  const synced = foldMachines(new Map(), {
    type: "SYNC",
    values: [machine("server"), machine("agent-1")],
  } satisfies NodeEvent);
  assert.deepEqual([...synced.keys()].toSorted(), ["agent-1", "server"]);

  const upserted = foldMachines(synced, {
    type: "MODIFIED",
    value: { ...machine("agent-1"), cordoned: true },
  } satisfies NodeEvent);
  assert.deepEqual(upserted.get("agent-1")?.cordoned, true);

  const removed = foldMachines(upserted, {
    type: "DELETED",
    value: machine("agent-1"),
  } satisfies NodeEvent);
  assert.deepEqual([...removed.keys()], ["server"]);
});

it("machines SYNC replaces state, so a machine missing from the snapshot is gone", () => {
  const before = foldMachines(new Map(), {
    type: "SYNC",
    values: [machine("server"), machine("agent-1")],
  } satisfies NodeEvent);
  const resynced = foldMachines(before, {
    type: "SYNC",
    values: [machine("server")],
  } satisfies NodeEvent);
  assert.deepEqual([...resynced.keys()], ["server"]);
});

it("pods SYNC keeps every pod per machine, grouped by node", () => {
  const synced = foldPods(new Map(), {
    type: "SYNC",
    values: [
      pod("worker-x", "agent-1"),
      pod("crashy", "agent-1"),
      pod("done-job", "agent-1"),
      pod("panel", "server"),
    ],
  } satisfies PodEvent);
  assert.deepEqual(
    podsOnMachine(synced, "agent-1")
      .map((entry) => entry.name)
      .toSorted(),
    ["crashy", "done-job", "worker-x"]
  );
  assert.deepEqual(
    podsOnMachine(synced, "server").map((entry) => entry.name),
    ["panel"]
  );
});

it("a pod event upserts without dropping its machine's other pods", () => {
  const synced = foldPods(new Map(), {
    type: "SYNC",
    values: [pod("worker-x", "agent-1"), pod("crashy", "agent-1")],
  } satisfies PodEvent);
  const upserted = foldPods(synced, {
    type: "MODIFIED",
    value: { ...pod("crashy", "agent-1"), restarts: 3 },
  } satisfies PodEvent);
  assert.deepEqual(
    podsOnMachine(upserted, "agent-1")
      .map((entry) => entry.name)
      .toSorted(),
    ["crashy", "worker-x"]
  );
  assert.deepEqual(
    podsOnMachine(upserted, "agent-1").find((entry) => entry.name === "crashy")
      ?.restarts,
    3
  );
});

it("a scheduled-away pod disappears from its old machine only", () => {
  const synced = foldPods(new Map(), {
    type: "SYNC",
    values: [pod("worker-x", "agent-1"), pod("other", "server")],
  } satisfies PodEvent);
  const removed = foldPods(synced, {
    type: "DELETED",
    value: pod("worker-x", "agent-1"),
  } satisfies PodEvent);
  assert.deepEqual(podsOnMachine(removed, "agent-1"), []);
  assert.deepEqual(
    podsOnMachine(removed, "server").map((entry) => entry.name),
    ["other"]
  );
});

it("pods are keyed by namespace and name: same name, two namespaces, two pods", () => {
  const synced = foldPods(new Map(), {
    type: "SYNC",
    values: [
      { ...pod("worker-x", "agent-1"), namespace: "sandbox" },
      { ...pod("worker-x", "agent-1"), namespace: "agents" },
    ],
  } satisfies PodEvent);
  assert.deepEqual([...synced.keys()].toSorted(), [
    "agents/worker-x",
    "sandbox/worker-x",
  ]);
  assert.deepEqual(podsOnMachine(synced, "agent-1").length, 2);
});

it("deleting one namespaced pod leaves its same-named twin alone", () => {
  const synced = foldPods(new Map(), {
    type: "SYNC",
    values: [
      { ...pod("worker-x", "agent-1"), namespace: "sandbox" },
      { ...pod("worker-x", "agent-1"), namespace: "agents" },
    ],
  } satisfies PodEvent);
  const removed = foldPods(synced, {
    type: "DELETED",
    value: { ...pod("worker-x", "agent-1"), namespace: "sandbox" },
  } satisfies PodEvent);
  assert.deepEqual([...removed.keys()], ["agents/worker-x"]);
});

it("a pod that moves between nodes exists only on its new machine", () => {
  const synced = foldPods(new Map(), {
    type: "SYNC",
    values: [pod("worker-x", "agent-1"), pod("other", "server")],
  } satisfies PodEvent);
  const moved = foldPods(synced, {
    type: "MODIFIED",
    value: pod("worker-x", "server"),
  } satisfies PodEvent);
  assert.deepEqual(podsOnMachine(moved, "agent-1"), []);
  assert.deepEqual(
    podsOnMachine(moved, "server")
      .map((entry) => entry.name)
      .toSorted(),
    ["other", "worker-x"]
  );
});

it("pod keys carry both parts of the identity", () => {
  assert.deepEqual(
    podKey({ ...pod("worker-x", "agent-1"), namespace: "agents" }),
    "agents/worker-x"
  );
});

// The service-level facts: one fold over the fake boundaries answers
// with whole envelopes — live status from the boundary script, pods
// grouped at read time, and usage merged from the grouped metrics
// query against the fold's own capacities.
it.effect("the fold publishes live envelopes with merged usage", () =>
  Effect.gen(function* () {
    const state = yield* MachinesState;
    // Both waits are publish-driven, not clock-driven: the envelope
    // arrives when the boundary script and the usage poll publish.
    const live = yield* state.machineChanges.pipe(
      Stream.filter((watch) => watch.status === "live"),
      Stream.runHead
    );
    const liveWatch = yield* expectSome(live);
    assert.equal(liveWatch.status, "live");

    const withUsage = yield* state.machineChanges.pipe(
      Stream.filter((watch) => watch.usage.length > 0),
      Stream.runHead
    );
    const watch = yield* expectSome(withUsage);
    assert.deepEqual(watch.usageUnavailable, false);
    // The fixture is a believable cluster: five machines, each with the
    // readings its own metrics can answer, none clamped, none over
    // capacity.
    assert.deepEqual(watch.machines.map((entry) => entry.name).toSorted(), [
      "agent-1",
      "agent-2",
      "agent-3",
      "build-1",
      "server",
    ]);
    assert.deepEqual(watch.usageIssues, []);
    for (const entry of watch.usage) {
      for (const percent of [
        entry.cpuPercent,
        entry.diskPercent,
        entry.memoryPercent,
      ]) {
        if (percent !== undefined) {
          assert.deepEqual(percent <= 100, true);
        }
      }
    }
    // agent-3 has no PersistentVolumeClaim: kubelet_volume_stats never
    // answers for it, so its disk reading is absent — and only that one.
    const agent3 = watch.usage.find((entry) => entry.name === "agent-3");
    assert.deepEqual(agent3?.cpuPercent !== undefined, true);
    assert.deepEqual(agent3?.memoryPercent !== undefined, true);
    assert.deepEqual(agent3?.diskPercent === undefined, true);
    // The builder's disk is filling toward the eviction threshold.
    const builder = watch.usage.find((entry) => entry.name === "build-1");
    assert.deepEqual(
      builder !== undefined &&
        builder.diskPercent !== undefined &&
        builder.diskPercent > 85,
      true
    );

    const first = yield* Stream.runHead(state.podChanges("server"));
    const pods = yield* expectSome(first);
    assert.deepEqual(pods.pods.map((entry) => entry.name).toSorted(), [
      "knowledge-retrieval",
      "panel",
    ]);
    assert.deepEqual(pods.status, "live");

    const allPods = yield* expectSome(
      yield* Stream.runHead(state.allPodChanges)
    );
    assert.deepEqual(
      allPods.pods
        .filter((entry) => entry.name === "panel")
        .map((entry) => entry.namespace)
        .toSorted(),
      ["agents", "sandbox"]
    );
    assert.deepEqual(
      allPods.pods.find(
        (entry) => entry.name === "panel" && entry.namespace === "sandbox"
      )?.nodeName,
      null
    );
  }).pipe(
    Effect.provide(
      MachinesState.layer.pipe(
        Layer.provide(Layer.mergeAll(KubernetesFake, VictoriaMetricsFake))
      )
    )
  )
);
