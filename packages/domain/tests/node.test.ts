import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import type {
  NodeCondition,
  NodeConditionStatus,
  NodeConditionType,
  NodeTaint,
  NodeTaintEffect,
} from "../src/node.ts";
import { Node } from "../src/node.ts";

const decode = Schema.decodeUnknownResult(Node);
const encode = Schema.encodeSync(Node);

// Projections of the node objects this cluster runs: the server's capacity
// and k3s reservations from the runbook and bootstrap/k3s-config.yaml, and
// an agent's NotReady and cordon states. A live capture is blocked from the
// build host by its NetworkPolicy (docs/console/metrics.md), so the values
// are assembled from those facts. Timestamps stand in for the API's times.
const heard = "2026-12-08T23:58:41Z";
const transitioned = "2026-11-01T09:00:12Z";
const condition = (
  type: NodeConditionType,
  status: NodeConditionStatus,
  reason: string,
  message: string,
  lastHeartbeatTime = heard,
  lastTransitionTime = transitioned
): NodeCondition => ({
  lastHeartbeatTime,
  lastTransitionTime,
  message,
  reason,
  status,
  type,
});
const taint = (
  key: string,
  effect: NodeTaintEffect,
  timeAdded: string | null
): NodeTaint => ({ effect, key, timeAdded, value: null });
const mistypedCondition = (patch: Readonly<Record<string, unknown>>) => ({
  ...condition("Ready", "True", "KubeletReady", ""),
  ...patch,
});
const mistypedTaint = (patch: Readonly<Record<string, unknown>>) => ({
  ...taint("dedicated", "NoSchedule", null),
  ...patch,
});

const server = {
  addresses: [
    { address: "10.0.0.10", type: "InternalIP" },
    { address: "server", type: "Hostname" },
  ],
  allocatable: {
    cpu: "30",
    "ephemeral-storage": "53687091200",
    memory: "62464Mi",
    pods: "110",
  },
  capacity: {
    cpu: "32",
    "ephemeral-storage": "61747748864",
    "hugepages-2Mi": "0",
    memory: "65536Mi",
    pods: "110",
  },
  conditions: [
    condition(
      "MemoryPressure",
      "False",
      "KubeletHasSufficientMemory",
      "kubelet has sufficient memory available"
    ),
    condition(
      "Ready",
      "True",
      "KubeletReady",
      "kubelet is posting ready status"
    ),
    condition(
      "NetworkUnavailable",
      "False",
      "RouteCreated",
      "route and gateway are configured"
    ),
  ],
  created: "2026-11-01T09:00:00Z",
  name: "server",
  taints: [],
  unschedulable: false,
  versions: {
    architecture: "amd64",
    containerRuntimeVersion: "containerd://2.1.5-k3s1",
    kernelVersion: "6.8.0-49-generic",
    kubeProxyVersion: "v1.36.4+k3s1",
    kubeletVersion: "v1.36.4+k3s1",
    operatingSystem: "linux",
    osImage: "Ubuntu 24.04.1 LTS",
  },
} as const;

const notReady = {
  ...server,
  addresses: [
    { address: "10.0.0.13", type: "InternalIP" },
    { address: "agent-3", type: "Hostname" },
  ],
  allocatable: {
    cpu: "7",
    "ephemeral-storage": "10485760Ki",
    memory: "8192Mi",
    pods: "110",
  },
  capacity: {
    cpu: "8",
    "ephemeral-storage": "10485760Ki",
    memory: "16384Mi",
    pods: "110",
  },
  conditions: [
    condition(
      "Ready",
      "Unknown",
      "NodeStatusUnknown",
      "kubelet stopped posting node status",
      "2026-12-08T23:40:02Z",
      "2026-12-08T23:41:00Z"
    ),
  ],
  name: "agent-3",
  taints: [
    taint(
      "node.kubernetes.io/unreachable",
      "NoExecute",
      "2026-12-08T23:41:00Z"
    ),
    taint("node.kubernetes.io/not-ready", "NoExecute", "2026-12-08T23:41:00Z"),
  ],
  unschedulable: false,
  versions: {
    ...server.versions,
    architecture: "arm64",
    kernelVersion: "6.8.0-1015-raspi",
  },
} as const;

const cordoned = {
  ...server,
  name: "agent-1",
  taints: [
    taint(
      "node.kubernetes.io/unschedulable",
      "NoSchedule",
      "2026-12-08T22:15:30Z"
    ),
  ],
  unschedulable: true,
} as const;

const samples = [server, notReady, cordoned];

it("decodes the cluster's node projections", () => {
  for (const sample of samples) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.name);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("keeps capacity and allocatable apart, with absent resources absent", () => {
  const decoded = Result.getOrThrow(decode(server));
  assert.equal(decoded.capacity.cpu, "32");
  assert.equal(decoded.allocatable.cpu, "30");
  assert.equal(decoded.capacity.memory, "65536Mi");
  assert.equal(decoded.allocatable.memory, "62464Mi");
  assert.isFalse("nvidia.com/gpu" in decoded.allocatable);
  assert.isFalse("nvidia.com/gpu" in decoded.capacity);
});

it("carries a NotReady node's unknown Ready condition and eviction taints", () => {
  const decoded = Result.getOrThrow(decode(notReady));
  const ready = decoded.conditions.find(
    (nodeCondition) => nodeCondition.type === "Ready"
  );
  assert.deepEqual(
    ready,
    condition(
      "Ready",
      "Unknown",
      "NodeStatusUnknown",
      "kubelet stopped posting node status",
      "2026-12-08T23:40:02Z",
      "2026-12-08T23:41:00Z"
    )
  );
  assert.deepEqual(
    decoded.taints.map((nodeTaint) => `${nodeTaint.key}:${nodeTaint.effect}`),
    [
      "node.kubernetes.io/unreachable:NoExecute",
      "node.kubernetes.io/not-ready:NoExecute",
    ]
  );
});

it("a cordoned node is unschedulable beside its live conditions", () => {
  const decoded = Result.getOrThrow(decode(cordoned));
  assert.isTrue(decoded.unschedulable);
  assert.isTrue(
    decoded.conditions.some(
      (nodeCondition) =>
        nodeCondition.type === "Ready" && nodeCondition.status === "True"
    )
  );
});

it("a condition without a reason, message, or timestamps decodes with nulls", () => {
  const bare = {
    lastHeartbeatTime: null,
    lastTransitionTime: null,
    message: null,
    reason: null,
    status: "True",
    type: "Ready",
  } as const;
  const decoded = Result.getOrThrow(decode({ ...server, conditions: [bare] }));
  assert.deepEqual(decoded.conditions, [bare]);
});

it("a taint without a value or added time decodes with nulls", () => {
  const bare = taint("dedicated", "NoSchedule", null);
  const decoded = Result.getOrThrow(decode({ ...server, taints: [bare] }));
  assert.deepEqual(decoded.taints, [bare]);
});

it("a condition type or status outside the API's sets is rejected", () => {
  for (const patch of [
    { type: "SchedulingDisabled" },
    { status: "True " },
    { status: "ready" },
    { status: "ConditionTrue" },
  ]) {
    const decoded = decode({
      ...server,
      conditions: [mistypedCondition(patch)],
    });
    assert.isTrue(Result.isFailure(decoded), JSON.stringify(patch));
  }
});

it("an unknown taint effect is rejected", () => {
  const decoded = decode({
    ...server,
    taints: [mistypedTaint({ effect: "NoExecuteNow" })],
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("an unknown address type is rejected", () => {
  const decoded = decode({
    ...server,
    addresses: [{ address: "example.test", type: "ExternalName" }],
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("an unknown architecture or operating system is rejected", () => {
  for (const versions of [
    { ...server.versions, architecture: "x86_64" },
    { ...server.versions, operatingSystem: "darwin" },
  ]) {
    assert.isTrue(Result.isFailure(decode({ ...server, versions })));
  }
});

it("a missing required field is rejected", () => {
  for (const sample of [
    { ...server, name: undefined },
    { ...server, created: undefined },
    { ...server, capacity: undefined },
    { ...server, allocatable: undefined },
    { ...server, taints: undefined },
    { ...server, conditions: undefined },
    { ...server, versions: undefined },
    { ...server, versions: { ...server.versions, kubeletVersion: undefined } },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("nodes round-trip through decode and encode", () => {
  for (const sample of samples) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(encode(decoded), sample);
  }
});
