import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { Event } from "../src/event.ts";

const decode = Schema.decodeUnknownResult(Event);
const encode = Schema.encodeSync(Event);

// Projections of the events this cluster emits, shaped as the API returns
// them. A live capture is blocked from the build host by its NetworkPolicy
// (docs/console/metrics.md), so the samples are assembled from the
// workloads in deploy/ and the API's own core/v1 Event fields. Timestamps
// stand in for the API's times on those objects.
const workerBackOff = {
  count: 27,
  created: "2026-12-09T00:31:09Z",
  firstSeen: "2026-12-09T00:31:09Z",
  involvedObject: {
    kind: "Pod",
    name: "factory-worker-53-c4n8k",
    namespace: "sandbox",
  },
  lastSeen: "2026-12-09T01:12:44Z",
  message:
    "Back-off restarting failed container=worker pod=factory-worker-53-c4n8k_sandbox(0d6f1a12-6f4e-4e0f-9d6e-2b0f1e2a3c4d)",
  name: "factory-worker-53-c4n8k.1830a1b2c3d4e5f6",
  namespace: "sandbox",
  reason: "BackOff",
  reportingComponent: "kubelet",
  type: "Warning",
} as const;

// The scheduler reports success once and does not aggregate it, so the
// API sends no count and no lastSeen.
const workerScheduled = {
  created: "2026-12-09T00:31:08Z",
  firstSeen: "2026-12-09T00:31:08Z",
  involvedObject: {
    kind: "Pod",
    name: "factory-worker-53-c4n8k",
    namespace: "sandbox",
  },
  lastSeen: null,
  message: "Successfully assigned sandbox/factory-worker-53-c4n8k to agent-1",
  name: "factory-worker-53-c4n8k.1830a1b2c3d4e5f7",
  namespace: "sandbox",
  reason: "Scheduled",
  reportingComponent: "default-scheduler",
  type: "Normal",
} as const;

const failedScheduling = {
  count: 12,
  created: "2026-12-08T05:59:50Z",
  firstSeen: "2026-12-08T05:59:50Z",
  involvedObject: {
    kind: "Pod",
    name: "factory-worker-5c1a9",
    namespace: "sandbox",
  },
  lastSeen: "2026-12-08T06:14:50Z",
  message:
    "0/3 nodes are available: 3 Insufficient cpu. preemption: 0/3 nodes are available: 3 No preemption victims found for incoming pod.",
  name: "factory-worker-5c1a9.1823a1b2c3d4e5f8",
  namespace: "sandbox",
  reason: "FailedScheduling",
  reportingComponent: "default-scheduler",
  type: "Warning",
} as const;

// A cluster-scoped object: the Node has no namespace of its own, while the
// event about it lives in the default namespace.
const nodeNotReady = {
  count: 3,
  created: "2026-12-08T23:41:02Z",
  firstSeen: "2026-12-08T23:41:02Z",
  involvedObject: {
    kind: "Node",
    name: "agent-2",
    namespace: null,
  },
  lastSeen: "2026-12-09T00:02:10Z",
  message: "Node agent-2 status is now: NodeNotReady",
  name: "agent-2.1823a1b2c3d4e5f9",
  namespace: "default",
  reason: "NodeNotReady",
  reportingComponent: "node-controller",
  type: "Warning",
} as const;

const samples = [
  workerBackOff,
  workerScheduled,
  failedScheduling,
  nodeNotReady,
];

it("decodes the cluster's event projections", () => {
  for (const sample of samples) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.name);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("an event about a cluster-scoped object carries no object namespace", () => {
  const decoded = Result.getOrThrow(decode(nodeNotReady));
  assert.equal(decoded.involvedObject.kind, "Node");
  assert.equal(decoded.involvedObject.namespace, null);
  assert.equal(decoded.namespace, "default");
});

it("an unaggregated event has no count", () => {
  const decoded = Result.getOrThrow(decode(workerScheduled));
  assert.isFalse("count" in decoded);
  assert.equal(decoded.lastSeen, null);
});

it("an event type outside Normal and Warning is rejected", () => {
  const decoded = decode({ ...workerBackOff, type: "Error" });
  assert.isTrue(Result.isFailure(decoded));
});

it("a negative count is rejected", () => {
  const decoded = decode({ ...workerBackOff, count: -1 });
  assert.isTrue(Result.isFailure(decoded));
});

it("a fractional count is rejected", () => {
  const decoded = decode({ ...workerBackOff, count: 1.5 });
  assert.isTrue(Result.isFailure(decoded));
});

it("a missing required field is rejected", () => {
  for (const sample of [
    { ...workerBackOff, created: undefined },
    { ...workerBackOff, firstSeen: undefined },
    { ...workerBackOff, involvedObject: undefined },
    { ...workerBackOff, lastSeen: undefined },
    { ...workerBackOff, message: undefined },
    { ...workerBackOff, name: undefined },
    { ...workerBackOff, namespace: undefined },
    { ...workerBackOff, reason: undefined },
    { ...workerBackOff, reportingComponent: undefined },
    { ...workerBackOff, type: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("events round-trip through decode and encode", () => {
  for (const sample of samples) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(encode(decoded), sample);
  }
});
