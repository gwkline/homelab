import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { LabelSelector, ReplicaSet } from "../src/replicaset.ts";

const decode = Schema.decodeUnknownResult(ReplicaSet);
const encode = Schema.encodeSync(ReplicaSet);

// ReplicaSet projections derived from the Deployments committed under
// deploy/, one row per shape the panel has to read. This environment cannot
// reach the API, so the names and timestamps are the only synthesized parts;
// the field shapes follow the stored objects those Deployments produce.
const panel = {
  availableReplicas: 1,
  conditions: [],
  created: "2026-12-08T22:41:12Z",
  desiredReplicas: 1,
  fullyLabeledReplicas: 1,
  images: ["ghcr.io/gwkline/homelab/panel:latest"],
  name: "panel-7d9c8f6b5",
  namespace: "agents",
  owner: "panel",
  readyReplicas: 1,
  selector: {
    matchExpressions: [],
    matchLabels: { app: "panel", "pod-template-hash": "7d9c8f6b5" },
  },
} as const;

const knowledgeIngest = {
  availableReplicas: 1,
  conditions: [],
  created: "2026-12-07T03:18:44Z",
  desiredReplicas: 1,
  fullyLabeledReplicas: 1,
  images: ["ghcr.io/gwkline/homelab/knowledge:latest"],
  name: "knowledge-ingest-5c9f6b8d7",
  namespace: "agents",
  owner: "knowledge-ingest",
  readyReplicas: 1,
  selector: {
    matchExpressions: [],
    matchLabels: {
      app: "knowledge-ingest",
      "pod-template-hash": "5c9f6b8d7",
    },
  },
} as const;

// A superseded revision kept at zero by its Deployment. The API omits the
// status counters when they are zero, so the projection carries none.
const scaledDown = {
  conditions: [],
  created: "2026-11-30T19:05:10Z",
  desiredReplicas: 0,
  images: ["ghcr.io/gwkline/homelab/knowledge:latest"],
  name: "knowledge-ingest-4b8d6f5c9",
  namespace: "agents",
  owner: "knowledge-ingest",
  selector: {
    matchExpressions: [],
    matchLabels: {
      app: "knowledge-ingest",
      "pod-template-hash": "4b8d6f5c9",
    },
  },
} as const;

// A revision whose pods could not be created. No ready count is reported,
// and the ReplicaFailure condition is the only one Kubernetes defines.
const failed = {
  conditions: [{ status: "True", type: "ReplicaFailure" }],
  created: "2026-12-08T14:02:37Z",
  desiredReplicas: 1,
  images: [
    "python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b",
  ],
  name: "email-classifier-6d8f7c5b9",
  namespace: "email-agent",
  owner: "email-classifier",
  selector: {
    matchExpressions: [],
    matchLabels: {
      app: "email-classifier",
      "pod-template-hash": "6d8f7c5b9",
    },
  },
} as const;

const samples = [panel, knowledgeIngest, scaledDown, failed];

it("decodes the cluster's ReplicaSet projections", () => {
  for (const sample of samples) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.name);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("a selector operator the API defines decodes", () => {
  for (const operator of ["In", "NotIn", "Exists", "DoesNotExist"]) {
    const decoded = Schema.decodeUnknownResult(LabelSelector)({
      matchExpressions: [{ key: "app", operator, values: [] }],
      matchLabels: {},
    });
    assert.isTrue(Result.isSuccess(decoded), operator);
  }
});

it("an absent status counter stays absent, never a zero", () => {
  const decoded = Result.getOrThrow(decode(scaledDown));
  assert.notProperty(decoded, "availableReplicas");
  assert.notProperty(decoded, "fullyLabeledReplicas");
  assert.notProperty(decoded, "readyReplicas");
});

it("a failed revision decodes with its ReplicaFailure condition", () => {
  const decoded = Result.getOrThrow(decode(failed));
  assert.deepEqual(decoded.conditions, [
    { status: "True", type: "ReplicaFailure" },
  ]);
});

it("an unknown condition status is rejected, never carried as a string", () => {
  const decoded = decode({
    ...failed,
    conditions: [{ status: "Maybe", type: "ReplicaFailure" }],
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("an unknown condition type is rejected", () => {
  const decoded = decode({
    ...failed,
    conditions: [{ status: "True", type: "Progressing" }],
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("an unknown selector operator is rejected", () => {
  const decoded = Schema.decodeUnknownResult(LabelSelector)({
    matchExpressions: [{ key: "app", operator: "Equals", values: [] }],
    matchLabels: {},
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("a missing required field is rejected", () => {
  for (const sample of [
    { ...panel, created: undefined },
    { ...panel, desiredReplicas: undefined },
    { ...panel, images: undefined },
    { ...panel, name: undefined },
    { ...panel, namespace: undefined },
    { ...panel, owner: undefined },
    { ...panel, selector: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("ReplicaSets round-trip through decode and encode", () => {
  for (const sample of samples) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(encode(decoded), sample);
  }
});
