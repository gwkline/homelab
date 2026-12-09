import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { Deployment } from "../src/deployment.ts";

const decode = Schema.decodeUnknownResult(Deployment);
const encode = Schema.encodeSync(Deployment);

// Projections of Deployments this cluster actually runs, one per manifest
// under deploy/. The timestamps and generations stand in for the API's
// creationTimestamp and metadata.generation on those objects.
const panel = {
  availableReplicas: 1,
  conditions: [
    {
      message: "Deployment has minimum availability.",
      reason: "MinimumReplicasAvailable",
      status: "True",
      type: "Available",
    },
    {
      message: 'ReplicaSet "panel-6d9f8c7b5" has successfully progressed.',
      reason: "NewReplicaSetAvailable",
      status: "True",
      type: "Progressing",
    },
  ],
  created: "2026-11-19T18:24:07Z",
  desiredReplicas: 1,
  generation: 42,
  images: ["ghcr.io/gwkline/homelab/panel:latest"],
  name: "panel",
  namespace: "agents",
  observedGeneration: 42,
  readyReplicas: 1,
  strategy: "RollingUpdate",
  updatedReplicas: 1,
} as const;

const grafana = {
  availableReplicas: 1,
  conditions: [
    {
      message: "Deployment has minimum availability.",
      reason: "MinimumReplicasAvailable",
      status: "True",
      type: "Available",
    },
    {
      message: 'ReplicaSet "grafana-7d84c67f9" has successfully progressed.',
      reason: "NewReplicaSetAvailable",
      status: "True",
      type: "Progressing",
    },
  ],
  created: "2026-10-07T18:18:41Z",
  desiredReplicas: 1,
  generation: 6,
  images: [
    "grafana/grafana:13.2.6@sha256:b21409d7951ddcfd63a4b49083e4ef2cc35bc1437d071813bf82bfb238b00bca",
  ],
  name: "grafana",
  namespace: "agents",
  observedGeneration: 6,
  readyReplicas: 1,
  strategy: "RollingUpdate",
  updatedReplicas: 1,
} as const;

const knowledgeEmbedder = {
  conditions: [
    {
      message: "Deployment does not have minimum availability.",
      reason: "MinimumReplicasUnavailable",
      status: "False",
      type: "Available",
    },
    {
      message: 'ReplicaSet "knowledge-embedder-6b9d4c8f7" is progressing.',
      reason: "ReplicaSetUpdated",
      status: "True",
      type: "Progressing",
    },
  ],
  created: "2026-12-09T00:12:31Z",
  desiredReplicas: 1,
  generation: 3,
  images: ["ghcr.io/gwkline/homelab/knowledge-embedder:latest"],
  name: "knowledge-embedder",
  namespace: "agents",
  observedGeneration: 3,
  strategy: "RollingUpdate",
  updatedReplicas: 1,
  unavailableReplicas: 1,
} as const;

const emailClassifier = {
  conditions: [
    {
      message: "Deployment does not have minimum availability.",
      reason: "MinimumReplicasUnavailable",
      status: "False",
      type: "Available",
    },
    {
      message:
        'ReplicaSet "email-classifier-5f7c9b6d4" has timed out progressing.',
      reason: "ProgressDeadlineExceeded",
      status: "False",
      type: "Progressing",
    },
  ],
  created: "2026-11-27T14:05:09Z",
  desiredReplicas: 1,
  generation: 12,
  images: [
    "python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b",
  ],
  name: "email-classifier",
  namespace: "email-agent",
  observedGeneration: 12,
  strategy: "RollingUpdate",
  updatedReplicas: 1,
  unavailableReplicas: 1,
} as const;

const samples = [panel, grafana, knowledgeEmbedder, emailClassifier];

it("decodes the cluster's Deployment projections", () => {
  for (const sample of samples) {
    const decoded = decode(sample);
    assert.isTrue(Result.isSuccess(decoded), sample.name);
    assert.deepEqual(Result.getOrThrow(decoded), sample);
  }
});

it("a count the API omitted stays absent, never zero", () => {
  for (const sample of [knowledgeEmbedder, emailClassifier]) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.isFalse("readyReplicas" in decoded, sample.name);
    assert.isFalse("availableReplicas" in decoded, sample.name);
  }
});

it("rollout state reads from the Progressing condition", () => {
  const healthy = Result.getOrThrow(decode(panel));
  const failed = Result.getOrThrow(decode(emailClassifier));
  const healthyProgressing = healthy.conditions.find(
    (condition) => condition.type === "Progressing"
  );
  const failedProgressing = failed.conditions.find(
    (condition) => condition.type === "Progressing"
  );
  assert.equal(healthyProgressing?.status, "True");
  assert.equal(healthyProgressing?.reason, "NewReplicaSetAvailable");
  assert.equal(failedProgressing?.status, "False");
  assert.equal(failedProgressing?.reason, "ProgressDeadlineExceeded");
});

it("both API strategies decode, and only those", () => {
  for (const strategy of ["Recreate", "RollingUpdate"]) {
    const decoded = decode({ ...panel, strategy });
    assert.isTrue(Result.isSuccess(decoded), strategy);
  }
  assert.isTrue(Result.isFailure(decode({ ...panel, strategy: "BlueGreen" })));
});

it("an unknown condition type is rejected, never carried as a string", () => {
  const decoded = decode({
    ...panel,
    conditions: [
      {
        message: "Deployment has minimum availability.",
        reason: "MinimumReplicasAvailable",
        status: "True",
        type: "Stalled",
      },
    ],
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("an unknown condition status is rejected", () => {
  for (const status of ["false", "true", "Ready"]) {
    const decoded = decode({
      ...panel,
      conditions: [
        {
          message: "Deployment has minimum availability.",
          reason: "MinimumReplicasAvailable",
          status,
          type: "Available",
        },
      ],
    });
    assert.isTrue(Result.isFailure(decoded), status);
  }
});

it("an impossible replica reading is an issue, never clamped", () => {
  for (const replicas of [-1, 1.5]) {
    assert.isTrue(
      Result.isFailure(decode({ ...panel, readyReplicas: replicas }))
    );
    assert.isTrue(
      Result.isFailure(decode({ ...panel, desiredReplicas: replicas }))
    );
  }
});

it("a missing required field is rejected", () => {
  for (const sample of [
    { ...panel, conditions: undefined },
    { ...panel, created: undefined },
    { ...panel, desiredReplicas: undefined },
    { ...panel, generation: undefined },
    { ...panel, images: undefined },
    { ...panel, name: undefined },
    { ...panel, namespace: undefined },
    { ...panel, strategy: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("Deployments round-trip through decode and encode", () => {
  for (const sample of samples) {
    const decoded = Result.getOrThrow(decode(sample));
    assert.deepEqual(encode(decoded), sample);
  }
});
