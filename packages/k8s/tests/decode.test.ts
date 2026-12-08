import { it } from "@effect/vitest";
import {
  decodeNodeJson,
  machineFromNodeJson,
  decodePodJson,
  podFromPodJson,
} from "@homelab/k8s/decode";
import { assert } from "vitest";

// A node exactly as the API sends it: every optional field present, the
// shape the fold sees against the seeded kind cluster.
const nodeJson = {
  metadata: {
    creationTimestamp: "2026-11-01T09:00:00Z",
    labels: {
      "kubernetes.io/arch": "amd64",
      "node-role.kubernetes.io/control-plane": "true",
    },
    name: "server",
  },
  spec: {},
  status: {
    addresses: [
      { address: "server", type: "Hostname" },
      { address: "10.0.0.10", type: "InternalIP" },
    ],
    capacity: { cpu: "32", memory: "65536Mi", pods: "110" },
    conditions: [
      { status: "False", type: "MemoryPressure" },
      { status: "True", type: "Ready" },
    ],
    nodeInfo: {
      architecture: "amd64",
      kernelVersion: "6.8.0-49-generic",
      kubeletVersion: "v1.36.4+k3s1",
      osImage: "Ubuntu 24.04.1 LTS",
    },
  },
};

it("a full node decodes into the machine projection", () => {
  const machine = machineFromNodeJson(decodeNodeJson(nodeJson));
  assert.deepStrictEqual(machine.name, "server");
  assert.deepStrictEqual(machine.roles, ["control-plane"]);
  assert.deepStrictEqual(machine.internalIp, "10.0.0.10");
  assert.deepStrictEqual(machine.ready, true);
  assert.deepStrictEqual(machine.cpuCores, 32);
  assert.deepStrictEqual(machine.memoryBytes, 68_719_476_736);
  assert.deepStrictEqual(machine.podCapacity, 110);
  assert.deepStrictEqual(machine.kubeletVersion, "v1.36.4+k3s1");
});

it("a stripped node still renders: every default is showable", () => {
  const machine = machineFromNodeJson(
    decodeNodeJson({
      metadata: { creationTimestamp: "2026-11-01T09:00:00Z", name: "agent-1" },
      spec: {},
      status: {},
    })
  );
  assert.deepStrictEqual(machine.ready, false);
  assert.deepStrictEqual(machine.internalIp, null);
  assert.deepStrictEqual(machine.os, "unknown");
  assert.deepStrictEqual(machine.cpuCores, 0);
  assert.deepStrictEqual(machine.conditions, []);
});

it("a cordoned node reports cordoned beside ready", () => {
  const machine = machineFromNodeJson(
    decodeNodeJson({
      metadata: { creationTimestamp: "2026-11-01T09:00:00Z", name: "agent-1" },
      spec: { unschedulable: true },
      status: { conditions: [{ status: "True", type: "Ready" }] },
    })
  );
  assert.deepStrictEqual(machine.cordoned, true);
  assert.deepStrictEqual(machine.ready, true);
});

it("a pod decodes with its restarts summed across containers", () => {
  const pod = podFromPodJson(
    decodePodJson({
      metadata: {
        creationTimestamp: "2026-12-01T08:00:00Z",
        name: "worker-x",
        namespace: "sandbox",
      },
      spec: { nodeName: "agent-1" },
      status: {
        containerStatuses: [{ restartCount: 3 }, { restartCount: 2 }],
        phase: "CrashLoopBackOff",
      },
    })
  );
  assert.deepStrictEqual(pod.restarts, 5);
  assert.deepStrictEqual(pod.nodeName, "agent-1");
});

it("a pending pod has no node and an unknown phase defaults sanely", () => {
  const pod = podFromPodJson(
    decodePodJson({
      metadata: {
        creationTimestamp: "2026-12-01T08:00:00Z",
        name: "pending-x",
        namespace: "sandbox",
      },
      spec: {},
      status: {},
    })
  );
  assert.deepStrictEqual(pod.nodeName, null);
  assert.deepStrictEqual(pod.phase, "Unknown");
});
