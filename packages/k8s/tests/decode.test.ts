import { it } from "@effect/vitest";
import {
  decodeNodeJson,
  decodePodJson,
  decodeWatchLine,
  machineFromNodeJson,
  podFromPodJson,
} from "@homelab/k8s/decode";
import { Effect, Exit } from "effect";
import { assert } from "vitest";

// A node exactly as the API sends it: every optional field present, the
// shape the fold sees against the seeded kind cluster.
const nodeJson = {
  metadata: {
    name: "server",
    creationTimestamp: "2026-11-01T09:00:00Z",
    labels: {
      "node-role.kubernetes.io/control-plane": "true",
      "kubernetes.io/arch": "amd64",
    },
  },
  spec: {},
  status: {
    addresses: [
      { type: "Hostname", address: "server" },
      { type: "InternalIP", address: "10.0.0.10" },
    ],
    conditions: [
      {
        type: "MemoryPressure",
        status: "False",
        lastTransitionTime: "2026-10-31T22:12:00Z",
      },
      { type: "Ready", status: "True" },
    ],
    capacity: { cpu: "32", memory: "65536Mi", pods: "110" },
    nodeInfo: {
      architecture: "amd64",
      osImage: "Ubuntu 24.04.1 LTS",
      kubeletVersion: "v1.36.4+k3s1",
      kernelVersion: "6.8.0-49-generic",
    },
  },
};

it.effect("a full node decodes into the machine projection", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeNodeJson(nodeJson);
    const machine = machineFromNodeJson(decoded);
    assert.deepEqual(machine.name, "server");
    assert.deepEqual(machine.roles, ["control-plane"]);
    assert.deepEqual(machine.internalIp, "10.0.0.10");
    assert.deepEqual(machine.ready, true);
    assert.deepEqual(machine.cpuCores, 32);
    assert.deepEqual(machine.memoryBytes, 68_719_476_736);
    assert.deepEqual(machine.podCapacity, 110);
    assert.deepEqual(machine.kubeletVersion, "v1.36.4+k3s1");
    assert.deepEqual(machine.conditions, [
      {
        type: "MemoryPressure",
        status: "False",
        lastTransitionTime: "2026-10-31T22:12:00Z",
      },
      { type: "Ready", status: "True", lastTransitionTime: null },
    ]);
  })
);

it.effect("a stripped node still renders: every default is showable", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeNodeJson({
      metadata: { name: "agent-1", creationTimestamp: "2026-11-01T09:00:00Z" },
      spec: {},
      status: {},
    });
    const machine = machineFromNodeJson(decoded);
    assert.deepEqual(machine.ready, false);
    assert.deepEqual(machine.internalIp, null);
    assert.deepEqual(machine.os, "unknown");
    assert.deepEqual(machine.cpuCores, 0);
    assert.deepEqual(machine.conditions, []);
  })
);

it.effect("a cordoned node reports cordoned beside ready", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeNodeJson({
      metadata: { name: "agent-1", creationTimestamp: "2026-11-01T09:00:00Z" },
      spec: { unschedulable: true },
      status: { conditions: [{ type: "Ready", status: "True" }] },
    });
    const machine = machineFromNodeJson(decoded);
    assert.deepEqual(machine.cordoned, true);
    assert.deepEqual(machine.ready, true);
  })
);

it.effect("a malformed node fails in the error channel, not by throwing", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(decodeNodeJson({ metadata: 4 }));
    assert.isTrue(Exit.isFailure(exit));
  })
);

it.effect(
  "a pod decodes with restarts summed and its waiting reason carried",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodePodJson({
        metadata: {
          name: "worker-x",
          namespace: "sandbox",
          creationTimestamp: "2026-12-01T08:00:00Z",
        },
        spec: {
          nodeName: "agent-1",
          containers: [{ name: "app" }, { name: "sidecar" }],
        },
        status: {
          phase: "Running",
          containerStatuses: [
            {
              restartCount: 3,
              ready: false,
              state: { waiting: { reason: "CrashLoopBackOff" } },
            },
            { restartCount: 2, ready: true, state: { running: {} } },
          ],
        },
      });
      const pod = podFromPodJson(decoded);
      assert.deepEqual(pod.restarts, 5);
      assert.deepEqual(pod.waitingReason, "CrashLoopBackOff");
      assert.deepEqual(pod.phase, "Running");
      assert.deepEqual(pod.nodeName, "agent-1");
      assert.deepEqual(pod.readyContainers, 1);
      assert.deepEqual(pod.totalContainers, 2);
    })
);

it.effect("a pending pod has no node, and an unknown phase is stated", () =>
  Effect.gen(function* () {
    const decoded = yield* decodePodJson({
      metadata: {
        name: "pending-x",
        namespace: "sandbox",
        creationTimestamp: "2026-12-01T08:00:00Z",
      },
      spec: { containers: [{ name: "waiting" }] },
      status: {},
    });
    const pod = podFromPodJson(decoded);
    assert.deepEqual(pod.nodeName, null);
    assert.deepEqual(pod.phase, "Unknown");
    assert.deepEqual(pod.waitingReason, null);
    assert.deepEqual(pod.readyContainers, null);
    assert.deepEqual(pod.totalContainers, 1);
  })
);

it.effect("a phase outside the API's literal set is rejected at the edge", () =>
  Effect.gen(function* () {
    // CrashLoopBackOff is a container waiting reason, never a pod phase;
    // the schema says so.
    const exit = yield* Effect.exit(
      decodePodJson({
        metadata: {
          name: "wrong",
          namespace: "sandbox",
          creationTimestamp: "2026-12-01T08:00:00Z",
        },
        spec: { containers: [] },
        status: { phase: "CrashLoopBackOff" },
      })
    );
    assert.isTrue(Exit.isFailure(exit));
  })
);

const ADDED_LINE = JSON.stringify({
  type: "ADDED",
  object: { anything: true },
});
const ERROR_LINE = JSON.stringify({
  type: "ERROR",
  object: { code: 410, message: "gone" },
});

it.effect("watch lines decode as events and ERROR envelopes", () =>
  Effect.gen(function* () {
    const event = yield* decodeWatchLine(ADDED_LINE);
    assert.deepEqual(event.type, "ADDED");

    const error = yield* Effect.exit(decodeWatchLine(ERROR_LINE));
    assert.isTrue(Exit.isSuccess(error));
    const line = Exit.isSuccess(error) ? error.value : null;
    if (line !== null && line.type === "ERROR") {
      assert.deepEqual(line.object.code, 410);
    } else {
      assert.fail("the ERROR envelope should decode");
    }
  })
);
