import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import {
  PersistentVolume,
  StorageClass,
  StorageClassVolumeBindingMode,
} from "../src/pv.ts";

const decodeVolume = Schema.decodeUnknownResult(PersistentVolume);
const decodeClass = Schema.decodeUnknownResult(StorageClass);

const GIB = 1_073_741_824;

// Projections of the volumes this cluster really runs, read from the
// committed manifests. The live API is unreachable from the build host
// (docs/console/metrics.md), so the SSD volumes come from
// deploy/work-t3code/base/ssd-storage.yaml and the provisioned volume from
// the panel-stats claim local-path bound in deploy/panel-storage/base/stats-pvc.yaml.
// Timestamps stand in for the API's creationTimestamp on those objects.
const ssdData = {
  accessModes: ["ReadWriteOnce"],
  capacityBytes: 60 * GIB,
  claim: { name: "data-work-t3code-ssd", namespace: "work" },
  created: "2026-11-19T18:24:07Z",
  name: "work-t3code-data-ssd",
  phase: "Bound",
  reclaimPolicy: "Retain",
  storageClass: null,
  volumeMode: "Filesystem",
} as const;

const ssdState = {
  accessModes: ["ReadWriteOnce"],
  capacityBytes: 40 * GIB,
  claim: { name: "t3state-work-t3code-ssd", namespace: "work" },
  created: "2026-11-19T18:24:07Z",
  name: "work-t3code-state-ssd",
  phase: "Bound",
  reclaimPolicy: "Retain",
  storageClass: null,
  volumeMode: "Filesystem",
} as const;

// A dynamically provisioned local-path volume behind an ordinary claim: the
// class created it, so it keeps Delete and the class name.
const provisioned = {
  accessModes: ["ReadWriteOnce"],
  capacityBytes: GIB,
  claim: { name: "panel-stats", namespace: "agents" },
  created: "2026-09-14T18:04:12Z",
  name: "pvc-0f2b8c1e-6a41-4d2f-9a77-3c5d1e0b7a44",
  phase: "Bound",
  reclaimPolicy: "Delete",
  storageClass: "local-path",
  volumeMode: "Filesystem",
} as const;

const samples = [ssdData, ssdState, provisioned];

it("decodes the cluster's persistent volume projections", () => {
  for (const sample of samples) {
    const decoded = decodeVolume(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.name);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("a statically created SSD volume keeps Retain and names no class", () => {
  const decoded = Result.getOrThrow(decodeVolume(ssdData));
  assert.equal(decoded.reclaimPolicy, "Retain");
  assert.isNull(decoded.storageClass);
  assert.deepEqual(decoded.claim, {
    name: "data-work-t3code-ssd",
    namespace: "work",
  });
  assert.equal(decoded.capacityBytes, 64_424_509_440);
});

it("every volume phase the API defines decodes", () => {
  for (const phase of ["Pending", "Available", "Bound", "Released", "Failed"]) {
    const decoded = decodeVolume({ ...provisioned, phase });
    assert.isTrue(Result.isSuccess(decoded), phase);
    assert.equal(Result.getOrThrow(decoded).phase, phase);
  }
});

it("every access mode the API defines decodes", () => {
  for (const accessMode of [
    "ReadWriteOnce",
    "ReadOnlyMany",
    "ReadWriteMany",
    "ReadWriteOncePod",
  ] as const) {
    const decoded = decodeVolume({
      ...provisioned,
      accessModes: [accessMode],
    });
    assert.isTrue(Result.isSuccess(decoded), accessMode);
    assert.deepEqual(Result.getOrThrow(decoded).accessModes, [accessMode]);
  }
});

it("both volume modes the API defines decode", () => {
  for (const volumeMode of ["Filesystem", "Block"]) {
    const decoded = decodeVolume({ ...provisioned, volumeMode });
    assert.isTrue(Result.isSuccess(decoded), volumeMode);
    assert.equal(Result.getOrThrow(decoded).volumeMode, volumeMode);
  }
});

it("every reclaim policy the API defines decodes", () => {
  for (const reclaimPolicy of ["Retain", "Delete", "Recycle"]) {
    const decoded = decodeVolume({ ...provisioned, reclaimPolicy });
    assert.isTrue(Result.isSuccess(decoded), reclaimPolicy);
    assert.equal(Result.getOrThrow(decoded).reclaimPolicy, reclaimPolicy);
  }
});

it("states outside the API's closed sets are rejected, never carried as strings", () => {
  const mistyped = [
    { ...provisioned, phase: "Terminating" },
    { ...provisioned, accessModes: ["ReadWrite"] },
    { ...provisioned, volumeMode: "Directory" },
    { ...provisioned, reclaimPolicy: "Archive" },
  ];
  for (const sample of mistyped) {
    assert.isTrue(
      Result.isFailure(decodeVolume(sample)),
      JSON.stringify(sample)
    );
  }
});

it("a capacity that is not a whole byte count is an issue, not a reading", () => {
  for (const capacityBytes of [-1, 1.5, "1073741824"]) {
    const decoded = decodeVolume({ ...provisioned, capacityBytes });
    assert.isTrue(Result.isFailure(decoded), JSON.stringify(capacityBytes));
  }
});

it("a volume missing its capacity is rejected rather than read as zero", () => {
  const { capacityBytes: _capacity, ...withoutCapacity } = provisioned;
  assert.isTrue(Result.isFailure(decodeVolume(withoutCapacity)));
});

it("an unbound volume carries no claim", () => {
  const decoded = Result.getOrThrow(
    decodeVolume({ ...provisioned, claim: null, phase: "Available" })
  );
  assert.isNull(decoded.claim);
});

it("volumes round-trip through decode and encode", () => {
  for (const sample of samples) {
    const decoded = Result.getOrThrow(decodeVolume(sample));
    assert.deepEqual(Schema.encodeSync(PersistentVolume)(decoded), sample);
  }
});

// The cluster's only class: k3s local-path. It is the default, binds once a
// pod is scheduled so the volume lands on that node, and refuses expansion.
const localPathClass = {
  allowVolumeExpansion: false,
  isDefault: true,
  name: "local-path",
  provisioner: "rancher.io/local-path",
  reclaimPolicy: "Delete",
  volumeBindingMode: "WaitForFirstConsumer",
} as const;

it("the cluster's local-path storage class decodes", () => {
  const decoded = decodeClass(localPathClass);
  assert.isTrue(Result.isSuccess(decoded));
  assert.deepEqual(Result.getOrThrow(decoded), localPathClass);
});

it("every binding mode the API defines decodes", () => {
  for (const volumeBindingMode of StorageClassVolumeBindingMode.literals) {
    const decoded = decodeClass({ ...localPathClass, volumeBindingMode });
    assert.isTrue(Result.isSuccess(decoded), volumeBindingMode);
    assert.equal(
      Result.getOrThrow(decoded).volumeBindingMode,
      volumeBindingMode
    );
  }
});

it("an expanding class and a non-default class decode", () => {
  const decoded = Result.getOrThrow(
    decodeClass({
      ...localPathClass,
      allowVolumeExpansion: true,
      isDefault: false,
    })
  );
  assert.isTrue(decoded.allowVolumeExpansion);
  assert.isFalse(decoded.isDefault);
});

it("a binding mode or reclaim policy the API cannot produce is rejected", () => {
  for (const sample of [
    { ...localPathClass, volumeBindingMode: "Lazy" },
    { ...localPathClass, reclaimPolicy: "Archive" },
  ]) {
    assert.isTrue(
      Result.isFailure(decodeClass(sample)),
      JSON.stringify(sample)
    );
  }
});

it("a storage class missing a required policy field is rejected", () => {
  const { volumeBindingMode: _binding, ...withoutBinding } = localPathClass;
  assert.isTrue(Result.isFailure(decodeClass(withoutBinding)));
});

it("storage classes round-trip through decode and encode", () => {
  const decoded = Result.getOrThrow(decodeClass(localPathClass));
  assert.deepEqual(Schema.encodeSync(StorageClass)(decoded), localPathClass);
});
