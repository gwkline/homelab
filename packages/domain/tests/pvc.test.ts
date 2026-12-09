import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { PersistentVolumeClaim } from "../src/pvc.ts";

const decode = Schema.decodeUnknownResult(PersistentVolumeClaim);
const encode = Schema.encodeSync(PersistentVolumeClaim);

const GIB = 1_073_741_824;

// Projections of the claims this cluster runs. Name, namespace, size and
// class come from deploy/*/base/*pvc.yaml; the phase, capacity and bound
// volume name are the steady-state values the API reports for each.
const panelStats = {
  accessModes: ["ReadWriteOnce"],
  capacityBytes: GIB,
  created: "2026-09-14T18:04:12Z",
  name: "panel-stats",
  namespace: "agents",
  phase: "Bound",
  requestedBytes: GIB,
  storageClass: "local-path",
  volumeMode: "Filesystem",
  volumeName: "pvc-0f2b8c1e-6a41-4d2f-9a77-3c5d1e0b7a44",
} as const;

const t3codeState = {
  accessModes: ["ReadWriteOnce"],
  capacityBytes: 5 * GIB,
  created: "2026-11-18T04:13:02Z",
  name: "t3state-t3code-0",
  namespace: "agents",
  phase: "Bound",
  requestedBytes: 5 * GIB,
  storageClass: "local-path",
  volumeMode: "Filesystem",
  volumeName: "pvc-5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f",
} as const;

const workT3codeState = {
  accessModes: ["ReadWriteOnce"],
  capacityBytes: 5 * GIB,
  created: "2026-11-24T08:17:10Z",
  name: "t3state-work-t3code-0",
  namespace: "work",
  phase: "Bound",
  requestedBytes: 5 * GIB,
  storageClass: "local-path",
  volumeMode: "Filesystem",
  volumeName: "pvc-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
} as const;

// A pre-bound local volume: the manifest sets volumeName and an explicit
// empty class, so the API reports "" rather than the default class.
const workT3codeData = {
  accessModes: ["ReadWriteOnce"],
  capacityBytes: 60 * GIB,
  created: "2026-11-24T08:17:44Z",
  name: "data-work-t3code-ssd",
  namespace: "work",
  phase: "Bound",
  requestedBytes: 60 * GIB,
  storageClass: "",
  volumeMode: "Filesystem",
  volumeName: "work-t3code-data-ssd",
} as const;

const pgBackup = {
  accessModes: ["ReadWriteOnce"],
  capacityBytes: 5 * GIB,
  created: "2026-11-19T22:41:37Z",
  name: "pg-backup",
  namespace: "database",
  phase: "Bound",
  requestedBytes: 5 * GIB,
  storageClass: "local-path",
  volumeMode: "Filesystem",
  volumeName: "pvc-9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a",
} as const;

const neural = {
  accessModes: ["ReadWriteOnce"],
  capacityBytes: 8 * GIB,
  created: "2026-11-21T12:06:19Z",
  name: "email-classifier-neural",
  namespace: "email-agent",
  phase: "Bound",
  requestedBytes: 8 * GIB,
  storageClass: "local-path",
  volumeMode: "Filesystem",
  volumeName: "pvc-3e4d5c6b-7a89-4012-9f3e-2d1c0b9a8f7e",
} as const;

const samples = [
  panelStats,
  t3codeState,
  workT3codeState,
  workT3codeData,
  pgBackup,
  neural,
];

it("decodes the cluster's PersistentVolumeClaim projections", () => {
  for (const sample of samples) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.name);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("a pending claim has no capacity reading and no bound volume yet", () => {
  const decoded = Result.getOrThrow(
    decode({
      accessModes: ["ReadWriteOnce"],
      created: "2026-12-01T10:00:00Z",
      name: "email-classifier-state",
      namespace: "email-agent",
      phase: "Pending",
      requestedBytes: 3 * GIB,
      storageClass: "local-path",
      volumeMode: "Filesystem",
    })
  );
  assert.equal(decoded.phase, "Pending");
  assert.isUndefined(decoded.capacityBytes);
  assert.isUndefined(decoded.volumeName);
});

it("a lost claim keeps its phase instead of returning to pending", () => {
  const decoded = Result.getOrThrow(decode({ ...panelStats, phase: "Lost" }));
  assert.equal(decoded.phase, "Lost");
});

it("an expanded claim reports a capacity beyond what it requested", () => {
  const decoded = Result.getOrThrow(
    decode({
      ...pgBackup,
      capacityBytes: 10 * GIB,
      requestedBytes: 5 * GIB,
    })
  );
  assert.equal(decoded.requestedBytes, 5 * GIB);
  assert.equal(decoded.capacityBytes, 10 * GIB);
  assert.isTrue(
    decoded.capacityBytes !== undefined &&
      decoded.capacityBytes > decoded.requestedBytes
  );
});

it("an explicit empty class stays distinct from a missing one", () => {
  const explicit = Result.getOrThrow(decode(workT3codeData));
  assert.equal(explicit.storageClass, "");

  const { storageClass: _omitted, ...withoutClass } = pgBackup;
  const missing = Result.getOrThrow(decode(withoutClass));
  assert.isUndefined(missing.storageClass);
});

it("decodes block volumes and the single-pod access mode", () => {
  const decoded = Result.getOrThrow(
    decode({
      ...neural,
      accessModes: ["ReadWriteOncePod"],
      volumeMode: "Block",
    })
  );
  assert.deepEqual(decoded.accessModes, ["ReadWriteOncePod"]);
  assert.equal(decoded.volumeMode, "Block");
});

it("rejects phases, access modes and volume modes outside the API's sets", () => {
  for (const sample of [
    { ...panelStats, phase: "Terminating" },
    { ...panelStats, phase: "bound" },
    { ...panelStats, accessModes: ["readwriteonce"] },
    { ...panelStats, accessModes: ["ReadOnlyOnce"] },
    { ...panelStats, volumeMode: "Raw" },
    { ...panelStats, volumeMode: "filesystem" },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)), JSON.stringify(sample));
  }
});

it("rejects a byte count the cluster could never report", () => {
  for (const sample of [
    { ...panelStats, capacityBytes: -1 },
    { ...panelStats, capacityBytes: Number.NaN },
    { ...panelStats, capacityBytes: Number.POSITIVE_INFINITY },
    { ...panelStats, requestedBytes: -1 },
    { ...panelStats, requestedBytes: Number.NaN },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)), JSON.stringify(sample));
  }
});

it("rejects a claim with no access modes or no requested size", () => {
  for (const sample of [
    { ...panelStats, accessModes: [] },
    { ...panelStats, requestedBytes: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)), JSON.stringify(sample));
  }
});

it("rejects empty names and an empty bound volume name", () => {
  for (const sample of [
    { ...panelStats, name: "" },
    { ...panelStats, namespace: "" },
    { ...panelStats, volumeName: "" },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)), JSON.stringify(sample));
  }
});

it("a missing required field is rejected", () => {
  for (const sample of [
    { ...panelStats, accessModes: undefined },
    { ...panelStats, created: undefined },
    { ...panelStats, name: undefined },
    { ...panelStats, namespace: undefined },
    { ...panelStats, requestedBytes: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("claims round-trip through decode and encode", () => {
  for (const sample of samples) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(encode(decoded), sample);
  }
});
