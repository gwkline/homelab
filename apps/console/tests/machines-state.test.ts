// The fold is the panel's one copy of Kubernetes state; these tests pin
// its contract: SYNC replaces everything (and keeps every pod per
// machine), single events upsert or remove, and rows never bleed across
// machines.
import { it } from "@effect/vitest";
import type { PodSummary } from "@homelab/domain/pod";
import type { NodeEvent, PodEvent } from "@homelab/k8s/errors";
import { assert } from "vitest";

import {
  foldMachines,
  foldPods,
  podsOnMachine,
} from "../server/src/machines-state.ts";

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
