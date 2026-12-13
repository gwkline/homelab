import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import {
  DaemonSet,
  DaemonSetConditionStatus,
  DaemonSetUpdateStrategyType,
} from "../src/daemonset.ts";

const decode = Schema.decodeUnknownResult(DaemonSet);
const encode = Schema.encodeSync(DaemonSet);

// The apps/v1 object the API returns for a node-wide agent, trimmed here to
// the fields the panel reads. The extra apiVersion, annotations and pod
// template fields are the API's own and must not break the decode.
const raw = {
  apiVersion: "apps/v1",
  kind: "DaemonSet",
  metadata: {
    annotations: {
      "deprecated.daemonset.template.generation": "1",
      "kubectl.kubernetes.io/last-applied-configuration": "{}",
    },
    creationTimestamp: "2026-10-07T18:18:41Z",
    generation: 1,
    labels: {
      "k8s-app": "kube-proxy",
    },
    name: "kube-proxy",
    namespace: "kube-system",
    resourceVersion: "1042",
    uid: "b7c1f2a4-3d5e-4f6a-8b9c-1a2b3c4d5e6f",
  },
  spec: {
    minReadySeconds: 0,
    revisionHistoryLimit: 10,
    selector: {
      matchLabels: {
        "k8s-app": "kube-proxy",
      },
    },
    template: {
      metadata: {
        labels: {
          "k8s-app": "kube-proxy",
        },
      },
      spec: {
        containers: [
          {
            command: ["/usr/local/bin/kube-proxy"],
            image: "registry.k8s.io/kube-proxy:v1.32.1",
            name: "kube-proxy",
          },
        ],
        restartPolicy: "Always",
        serviceAccountName: "kube-proxy",
      },
    },
    updateStrategy: {
      rollingUpdate: {
        maxSurge: 0,
        maxUnavailable: 1,
      },
      type: "RollingUpdate",
    },
  },
  status: {
    collisionCount: 0,
    currentNumberScheduled: 3,
    desiredNumberScheduled: 3,
    numberAvailable: 3,
    numberMisscheduled: 0,
    numberReady: 3,
    numberUnavailable: 0,
    observedGeneration: 1,
    updatedNumberScheduled: 3,
  },
} as const;

// The same object reduced to what the schema models: decode strips the rest.
const expected = {
  metadata: {
    creationTimestamp: "2026-10-07T18:18:41Z",
    generation: 1,
    labels: {
      "k8s-app": "kube-proxy",
    },
    name: "kube-proxy",
    namespace: "kube-system",
    resourceVersion: "1042",
    uid: "b7c1f2a4-3d5e-4f6a-8b9c-1a2b3c4d5e6f",
  },
  spec: {
    minReadySeconds: 0,
    revisionHistoryLimit: 10,
    selector: {
      matchLabels: {
        "k8s-app": "kube-proxy",
      },
    },
    template: {
      metadata: {
        labels: {
          "k8s-app": "kube-proxy",
        },
      },
      spec: {
        containers: [
          {
            image: "registry.k8s.io/kube-proxy:v1.32.1",
            name: "kube-proxy",
          },
        ],
      },
    },
    updateStrategy: {
      rollingUpdate: {
        maxSurge: 0,
        maxUnavailable: 1,
      },
      type: "RollingUpdate",
    },
  },
  status: {
    collisionCount: 0,
    currentNumberScheduled: 3,
    desiredNumberScheduled: 3,
    numberAvailable: 3,
    numberMisscheduled: 0,
    numberReady: 3,
    numberUnavailable: 0,
    observedGeneration: 1,
    updatedNumberScheduled: 3,
  },
} as const;

it("a healthy rolling-update DaemonSet decodes, ignoring fields it does not read", () => {
  const decoded = Result.getOrThrow(decode(raw));
  assert.deepEqual(decoded, expected);
});

it("a DaemonSet the controller has not observed yet has no status", () => {
  const decoded = Result.getOrThrow(
    decode({ metadata: raw.metadata, spec: raw.spec })
  );
  assert.isUndefined(decoded.status);
});

it("counters the API has not reported stay absent instead of becoming zero", () => {
  const decoded = Result.getOrThrow(
    decode({
      ...raw,
      status: {
        currentNumberScheduled: 3,
        desiredNumberScheduled: 3,
        numberMisscheduled: 0,
        numberReady: 0,
      },
    })
  );

  assert.equal(decoded.status?.numberReady, 0);
  assert.isUndefined(decoded.status?.numberAvailable);
  assert.isUndefined(decoded.status?.numberUnavailable);
  assert.isUndefined(decoded.status?.updatedNumberScheduled);
  assert.isUndefined(decoded.status?.observedGeneration);
  assert.isUndefined(decoded.status?.collisionCount);
  assert.isUndefined(decoded.status?.conditions);
});

it("a status missing a counter the API always writes is rejected", () => {
  const decoded = decode({
    ...raw,
    status: {
      currentNumberScheduled: 3,
      numberMisscheduled: 0,
      numberReady: 3,
    },
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("an impossible count is rejected, never clamped into range", () => {
  for (const status of [
    { ...raw.status, desiredNumberScheduled: -1 },
    { ...raw.status, numberReady: 1.5 },
  ]) {
    assert.isTrue(
      Result.isFailure(decode({ ...raw, status })),
      JSON.stringify(status)
    );
  }
});

it("an OnDelete strategy has no rolling-update block", () => {
  const decoded = Result.getOrThrow(
    decode({
      ...raw,
      spec: { ...raw.spec, updateStrategy: { type: "OnDelete" } },
    })
  );
  assert.deepEqual(decoded.spec.updateStrategy, { type: "OnDelete" });
});

it("every update strategy the API defines decodes", () => {
  for (const type of DaemonSetUpdateStrategyType.literals) {
    const decoded = decode({
      ...raw,
      spec: { ...raw.spec, updateStrategy: { type } },
    });
    assert.isTrue(Result.isSuccess(decoded), type);
    assert.equal(Result.getOrThrow(decoded).spec.updateStrategy.type, type);
  }
});

it("an unknown update strategy is rejected", () => {
  const decoded = decode({
    ...raw,
    spec: { ...raw.spec, updateStrategy: { type: "BlueGreen" } },
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("maxSurge and maxUnavailable keep absolute and percentage forms apart", () => {
  const decoded = Result.getOrThrow(
    decode({
      ...raw,
      spec: {
        ...raw.spec,
        updateStrategy: {
          rollingUpdate: { maxSurge: "10%", maxUnavailable: 0 },
          type: "RollingUpdate",
        },
      },
    })
  );

  assert.equal(decoded.spec.updateStrategy.rollingUpdate?.maxSurge, "10%");
  assert.equal(decoded.spec.updateStrategy.rollingUpdate?.maxUnavailable, 0);
});

it("every condition status the API defines decodes", () => {
  for (const status of DaemonSetConditionStatus.literals) {
    const decoded = decode({
      ...raw,
      status: {
        ...raw.status,
        conditions: [{ status, type: "Ready" }],
      },
    });
    assert.isTrue(Result.isSuccess(decoded), status);
    assert.equal(
      Result.getOrThrow(decoded).status?.conditions?.[0]?.status,
      status
    );
  }
});

it("a condition type stays open because the API defines no closed set", () => {
  const decoded = decode({
    ...raw,
    status: {
      ...raw.status,
      conditions: [
        {
          lastTransitionTime: "2026-12-09T00:00:00Z",
          message: "the controller's own wording",
          reason: "SomeFutureReason",
          status: "True",
          type: "SomeFutureCondition",
        },
      ],
    },
  });

  assert.isTrue(Result.isSuccess(decoded));
  assert.equal(
    Result.getOrThrow(decoded).status?.conditions?.[0]?.type,
    "SomeFutureCondition"
  );
});

it("an unknown condition status is rejected", () => {
  const decoded = decode({
    ...raw,
    status: {
      ...raw.status,
      conditions: [{ status: "Maybe", type: "Ready" }],
    },
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("a DaemonSet round-trips through decode and encode", () => {
  const decoded = Result.getOrThrow(decode(raw));
  assert.deepEqual(encode(decoded), expected);
});
