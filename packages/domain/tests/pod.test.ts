import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { Pod } from "../src/pod.ts";

const decode = Schema.decodeUnknownResult(Pod);
const emptyIdentity = { conditions: [], labels: {}, uid: null } as const;
const encode = Schema.encodeSync(Pod);

// Representative projections keep declared resources and owner references.
const t3codeContainer = {
  image: "ghcr.io/gwkline/homelab/t3code:latest",
  name: "t3code",
  ready: true,
  resources: {
    limits: { cpuCores: null, memoryBytes: 25_769_803_776 },
    requests: { cpuCores: 1, memoryBytes: 4_294_967_296 },
  },
  restarts: 0,
  previousTermination: null,
  state: { _tag: "Running", startedAt: "2026-12-08T09:12:04Z" },
} as const;

const t3code = {
  containers: [t3codeContainer],
  ...emptyIdentity,
  created: "2026-12-08T09:11:30Z",
  initContainers: [],
  name: "t3code-desktop-0",
  namespace: "agents",
  nodeName: "gkline-desktop",
  owners: [
    {
      controller: true,
      kind: "StatefulSet",
      name: "t3code-desktop",
      uid: null,
    },
  ],
  phase: "Running",
  qosClass: "Burstable",
} as const;

const panelContainer = {
  image: "ghcr.io/gwkline/homelab/panel:latest",
  name: "panel",
  previousTermination: null,
  ready: true,
  resources: {
    limits: { cpuCores: null, memoryBytes: 536_870_912 },
    requests: { cpuCores: 0.05, memoryBytes: 134_217_728 },
  },
  restarts: 0,
  state: { _tag: "Running", startedAt: "2026-11-27T12:00:06Z" },
} as const;

const panel = {
  containers: [panelContainer],
  ...emptyIdentity,
  created: "2026-11-27T12:00:00Z",
  initContainers: [],
  name: "panel-7d8c9f6b5-4m2xj",
  namespace: "agents",
  nodeName: "agent-2",
  owners: [
    {
      controller: true,
      kind: "ReplicaSet",
      name: "panel-7d8c9f6b5",
      uid: null,
    },
  ],
  phase: "Running",
  qosClass: "Burstable",
} as const;

const skillsSync = {
  image: "ghcr.io/gwkline/homelab/hermes:latest",
  name: "skills-sync",
  previousTermination: null,
  ready: false,
  resources: {
    limits: { cpuCores: null, memoryBytes: null },
    requests: { cpuCores: null, memoryBytes: null },
  },
  restarts: 0,
  state: {
    _tag: "Terminated",
    exitCode: 0,
    finishedAt: "2026-11-24T06:03:12Z",
    reason: "Completed",
    startedAt: "2026-11-24T06:03:00Z",
  },
} as const;

const hermesContainer = {
  image: "ghcr.io/gwkline/homelab/hermes:latest",
  name: "hermes",
  previousTermination: null,
  ready: true,
  resources: {
    limits: { cpuCores: null, memoryBytes: 4_294_967_296 },
    requests: { cpuCores: 0.5, memoryBytes: 1_073_741_824 },
  },
  restarts: 0,
  state: { _tag: "Running", startedAt: "2026-11-24T06:03:20Z" },
} as const;

const hermes = {
  containers: [hermesContainer],
  ...emptyIdentity,
  created: "2026-11-24T06:02:48Z",
  initContainers: [skillsSync],
  name: "hermes-0",
  namespace: "agents",
  nodeName: "agent-1",
  owners: [
    { controller: true, kind: "StatefulSet", name: "hermes", uid: null },
  ],
  phase: "Running",
  qosClass: "Burstable",
} as const;

const victoriametrics = {
  containers: [
    {
      image:
        "victoriametrics/victoria-metrics:v1.156.0@sha256:da8a90ac0912f16589be2b96a6441a2fca4bca415c83783d972d92e3b5b66970",
      name: "victoriametrics",
      previousTermination: null,
      ready: true,
      resources: {
        limits: { cpuCores: 1, memoryBytes: 2_147_483_648 },
        requests: { cpuCores: 0.25, memoryBytes: 536_870_912 },
      },
      restarts: 0,
      state: { _tag: "Running", startedAt: "2026-11-02T09:00:08Z" },
    },
  ],
  ...emptyIdentity,
  created: "2026-11-02T09:00:00Z",
  initContainers: [],
  name: "victoriametrics-0",
  namespace: "agents",
  nodeName: "agent-1",
  owners: [
    {
      controller: true,
      kind: "StatefulSet",
      name: "victoriametrics",
      uid: null,
    },
  ],
  phase: "Running",
  qosClass: "Burstable",
} as const;

// A waiting container explains the failure while phase remains Running.
const crashLooping = {
  containers: [
    {
      image: "ghcr.io/gwkline/homelab/factory/worker:latest",
      name: "worker",
      previousTermination: null,
      ready: false,
      resources: {
        limits: { cpuCores: 0.5, memoryBytes: 536_870_912 },
        requests: { cpuCores: 0.1, memoryBytes: 134_217_728 },
      },
      restarts: 4,
      state: {
        _tag: "Waiting",
        reason: "CrashLoopBackOff",
      },
    },
  ],
  ...emptyIdentity,
  created: "2026-12-08T05:40:00Z",
  initContainers: [],
  name: "factory-worker-29f7c",
  namespace: "sandbox",
  nodeName: "agent-2",
  owners: [
    { controller: true, kind: "Job", name: "factory-worker-29f7c", uid: null },
  ],
  phase: "Running",
  qosClass: "Burstable",
} as const;

// An unscheduled pod has no node or container status yet.
const unscheduled = {
  containers: [
    {
      image: "ghcr.io/gwkline/homelab/factory/worker:latest",
      name: "worker",
      previousTermination: null,
      ready: false,
      resources: {
        limits: { cpuCores: 0.5, memoryBytes: 536_870_912 },
        requests: { cpuCores: 0.1, memoryBytes: 134_217_728 },
      },
      restarts: 0,
      state: null,
    },
  ],
  ...emptyIdentity,
  created: "2026-12-08T05:59:50Z",
  initContainers: [],
  name: "factory-worker-5c1a9",
  namespace: "sandbox",
  nodeName: null,
  owners: [
    { controller: true, kind: "Job", name: "factory-worker-5c1a9", uid: null },
  ],
  phase: "Pending",
  qosClass: null,
} as const;

const samples = [
  t3code,
  panel,
  hermes,
  victoriametrics,
  crashLooping,
  unscheduled,
];

it("decodes the cluster's pod projections", () => {
  for (const sample of samples) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.name);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("an init container keeps its terminal state beside the running container", () => {
  const decoded = Result.getOrThrow(decode(hermes));
  assert.deepEqual(decoded.initContainers, [skillsSync]);
  assert.deepEqual(decoded.containers, [hermesContainer]);
});

it("a waiting container keeps its reason while the pod phase stays Running", () => {
  const decoded = Result.getOrThrow(decode(crashLooping));
  assert.equal(decoded.phase, "Running");
  const [container] = decoded.containers;
  assert.isDefined(container);
  assert.deepEqual(container.state, {
    _tag: "Waiting",
    reason: "CrashLoopBackOff",
  });
});
it("an unscheduled pod has no node, no QoS class and no container state", () => {
  const decoded = Result.getOrThrow(decode(unscheduled));
  assert.equal(decoded.nodeName, null);
  assert.equal(decoded.qosClass, null);
  const [container] = decoded.containers;
  assert.isDefined(container);
  assert.equal(container.state, null);
});
it("owners keep the API's reference order", () => {
  const decoded = Result.getOrThrow(decode(hermes));
  assert.deepEqual(decoded.owners, [
    { controller: true, kind: "StatefulSet", name: "hermes", uid: null },
  ]);
});
it("a phase outside the API's literal set is rejected", () => {
  const decoded = decode({ ...panel, phase: "Evicted" });
  assert.isTrue(Result.isFailure(decoded));
});
it("a QoS class outside the API's literal set is rejected", () => {
  const decoded = decode({ ...panel, qosClass: "GuaranteedPlus" });
  assert.isTrue(Result.isFailure(decoded));
});
it("a container state outside the three the API reports is rejected", () => {
  const decoded = decode({
    ...panel,
    containers: [{ ...panelContainer, state: { _tag: "Paused" } }],
  });
  assert.isTrue(Result.isFailure(decoded));
});
it("a missing required field is rejected", () => {
  for (const sample of [
    { ...panel, containers: undefined },
    { ...panel, created: undefined },
    { ...panel, name: undefined },
    { ...panel, namespace: undefined },
    { ...panel, owners: undefined },
    { ...panel, phase: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});
it("pods round-trip through decode and encode", () => {
  for (const sample of samples) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(encode(decoded), sample);
  }
});
