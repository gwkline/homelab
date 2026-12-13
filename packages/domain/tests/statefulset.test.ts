import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { StatefulSet } from "../src/statefulset.ts";

const decode = Schema.decodeUnknownResult(StatefulSet);
const encode = Schema.encodeSync(StatefulSet);

// Projections of the StatefulSets this cluster runs. The spec fields come
// from deploy/*/base/statefulset.yaml; the statuses are the steady-state
// shape the API reports for a ready one-replica set. The revision names
// stand in for the ControllerRevision names the API returns on those
// objects.
const hermes = {
  availableReplicas: 1,
  containers: [
    {
      image: "ghcr.io/gwkline/homelab/hermes:latest",
      name: "skills-sync",
    },
    {
      image: "ghcr.io/gwkline/homelab/hermes:latest",
      name: "hermes",
    },
  ],
  created: "2026-11-18T04:12:31Z",
  currentReplicas: 1,
  currentRevision: "hermes-6b9f8c7d5",
  name: "hermes",
  namespace: "agents",
  podManagementPolicy: "OrderedReady",
  readyReplicas: 1,
  replicas: 1,
  serviceName: "hermes-headless",
  updateRevision: "hermes-6b9f8c7d5",
  updateStrategy: "RollingUpdate",
  updatedReplicas: 1,
} as const;

const t3code = {
  availableReplicas: 1,
  containers: [
    {
      image: "ghcr.io/gwkline/homelab/t3code:latest",
      name: "skills-sync",
    },
    {
      image: "ghcr.io/gwkline/homelab/t3code:latest",
      name: "t3code",
    },
  ],
  created: "2026-11-20T19:41:08Z",
  currentReplicas: 1,
  currentRevision: "t3code-6c7d8e9f0",
  name: "t3code",
  namespace: "agents",
  podManagementPolicy: "OrderedReady",
  readyReplicas: 1,
  replicas: 1,
  serviceName: "t3code-headless",
  updateRevision: "t3code-6c7d8e9f0",
  updateStrategy: "RollingUpdate",
  updatedReplicas: 1,
} as const;

const cloudbeaver = {
  availableReplicas: 1,
  containers: [
    {
      image:
        "dbeaver/cloudbeaver:26.2.4@sha256:1b9e645bbbf44d5f8aefa4fca740311e438bc9255ecec2c8be2244744d5f603c",
      name: "cloudbeaver",
    },
  ],
  created: "2026-11-22T10:07:44Z",
  currentReplicas: 1,
  currentRevision: "cloudbeaver-5b6c7d8e9",
  name: "cloudbeaver",
  namespace: "agents",
  podManagementPolicy: "OrderedReady",
  readyReplicas: 1,
  replicas: 1,
  serviceName: "cloudbeaver-headless",
  updateRevision: "cloudbeaver-5b6c7d8e9",
  updateStrategy: "RollingUpdate",
  updatedReplicas: 1,
} as const;

const workT3code = {
  availableReplicas: 1,
  containers: [
    {
      image: "ghcr.io/gwkline/homelab/t3code:latest",
      name: "work-t3code",
    },
  ],
  created: "2026-11-24T08:16:53Z",
  currentReplicas: 1,
  currentRevision: "work-t3code-4a5b6c7d8",
  name: "work-t3code",
  namespace: "work",
  podManagementPolicy: "OrderedReady",
  readyReplicas: 1,
  replicas: 1,
  serviceName: "work-t3code-headless",
  updateRevision: "work-t3code-4a5b6c7d8",
  updateStrategy: "RollingUpdate",
  updatedReplicas: 1,
} as const;

const samples = [hermes, t3code, cloudbeaver, workT3code];

it("decodes the cluster's StatefulSet projections", () => {
  for (const sample of samples) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.name);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("keeps init containers ahead of the containers they precede", () => {
  const decoded = Result.getOrThrow(decode(hermes));
  assert.deepEqual(
    decoded.containers.map((container) => container.name),
    ["skills-sync", "hermes"]
  );
});

it("keeps current and updated revisions apart during a rollout", () => {
  const rollingOut = {
    ...t3code,
    availableReplicas: 1,
    currentReplicas: 3,
    currentRevision: "t3code-4f3e2d1c0",
    readyReplicas: 1,
    replicas: 3,
    updateRevision: "t3code-9a8b7c6d5",
    updatedReplicas: 1,
  };
  const decoded = Result.getOrThrow(decode(rollingOut));
  assert.equal(decoded.currentRevision, "t3code-4f3e2d1c0");
  assert.equal(decoded.updateRevision, "t3code-9a8b7c6d5");
  assert.isBelow(decoded.readyReplicas, decoded.replicas);
  assert.isBelow(decoded.updatedReplicas, decoded.currentReplicas);
});

it("decodes the strategies the cluster's own objects do not use", () => {
  const onDelete = Result.getOrThrow(
    decode({ ...t3code, updateStrategy: "OnDelete" })
  );
  assert.equal(onDelete.updateStrategy, "OnDelete");

  const parallel = Result.getOrThrow(
    decode({ ...t3code, podManagementPolicy: "Parallel" })
  );
  assert.equal(parallel.podManagementPolicy, "Parallel");
});

it("rejects a strategy or pod management policy outside the enumeration", () => {
  for (const sample of [
    { ...t3code, updateStrategy: "Recreate" },
    { ...t3code, updateStrategy: "rollingUpdate" },
    { ...t3code, updateStrategy: "" },
    { ...t3code, podManagementPolicy: "Sequential" },
    { ...t3code, podManagementPolicy: "orderedready" },
    { ...t3code, podManagementPolicy: "" },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)), JSON.stringify(sample));
  }
});

it("rejects a replica count the API could never report", () => {
  for (const sample of [
    { ...t3code, replicas: -1 },
    { ...t3code, readyReplicas: 0.5 },
    { ...t3code, updatedReplicas: Number.NaN },
    { ...t3code, availableReplicas: Number.POSITIVE_INFINITY },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)), JSON.stringify(sample));
  }
});

it("a missing revision stays null, never an empty name", () => {
  const notYetRevised = {
    ...t3code,
    currentRevision: null,
    updateRevision: null,
  };
  const decoded = Result.getOrThrow(decode(notYetRevised));
  assert.isNull(decoded.currentRevision);
  assert.isNull(decoded.updateRevision);
  assert.isTrue(Result.isFailure(decode({ ...t3code, currentRevision: "" })));
});

it("rejects empty names, namespaces, services and containers", () => {
  for (const sample of [
    { ...t3code, name: "" },
    { ...t3code, namespace: "" },
    { ...t3code, serviceName: "" },
    { ...t3code, containers: [] },
    { ...t3code, containers: [{ image: "", name: "t3code" }] },
    { ...t3code, containers: [{ image: "x", name: "" }] },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)), JSON.stringify(sample));
  }
});

it("a missing required field is rejected", () => {
  for (const sample of [
    { ...t3code, name: undefined },
    { ...t3code, namespace: undefined },
    { ...t3code, created: undefined },
    { ...t3code, replicas: undefined },
    { ...t3code, readyReplicas: undefined },
    { ...t3code, containers: undefined },
    { ...t3code, serviceName: undefined },
    { ...t3code, updateStrategy: undefined },
    { ...t3code, podManagementPolicy: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("StatefulSets round-trip through decode and encode", () => {
  for (const sample of samples) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(encode(decoded), sample);
  }
});
