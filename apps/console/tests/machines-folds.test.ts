import { it } from "@effect/vitest";
import type { Pod } from "@homelab/domain/pod";
import type { NodeEvent, PodEvent } from "@homelab/k8s/errors";
import { assert } from "vitest";

import {
  foldMachines,
  foldPods,
  podKey,
  podsOnMachine,
} from "../server/src/machines-folds.ts";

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

const pod = (name: string, node: string): Pod => ({
  containers: [
    {
      image: "fixture",
      name: "main",
      previousTermination: null,
      ready: true,
      resources: {
        limits: { cpuCores: null, memoryBytes: null },
        requests: { cpuCores: null, memoryBytes: null },
      },
      restarts: 0,
      state: { _tag: "Running", startedAt: "2026-12-01T08:00:00Z" },
    },
  ],
  conditions: [],
  labels: {},
  uid: `${name}-uid`,
  initContainers: [],
  owners: [],
  qosClass: null,
  name,
  namespace: "sandbox",
  nodeName: node,
  phase: "Running",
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
  const crashy = pod("crashy", "agent-1");
  const synced = foldPods(new Map(), {
    type: "SYNC",
    values: [pod("worker-x", "agent-1"), crashy],
  } satisfies PodEvent);
  const upserted = foldPods(synced, {
    type: "MODIFIED",
    value: {
      ...crashy,
      containers: crashy.containers.map((container) => ({
        ...container,
        restarts: 3,
      })),
    },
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

it("a replacement UID supersedes the prior pod and ignores its late deletion", () => {
  const original = { ...pod("worker-x", "agent-1"), uid: "old-uid" };
  const replacement = { ...pod("worker-x", "agent-1"), uid: "new-uid" };
  const synced = foldPods(new Map(), { type: "SYNC", values: [original] });
  const replaced = foldPods(synced, { type: "ADDED", value: replacement });
  const afterLateDelete = foldPods(replaced, {
    type: "DELETED",
    value: original,
  });
  assert.equal(afterLateDelete.get("sandbox/worker-x")?.uid, "new-uid");
});

it("a replacement SYNC removes detail for pods that disappeared during reconnect", () => {
  const before = foldPods(new Map(), {
    type: "SYNC",
    values: [pod("worker-x", "agent-1"), pod("gone", "agent-1")],
  });
  const after = foldPods(before, {
    type: "SYNC",
    values: [pod("worker-x", "agent-1")],
  });
  assert.deepEqual([...after.keys()], ["sandbox/worker-x"]);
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
