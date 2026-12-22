import { it } from "@effect/vitest";
import type {
  DeploymentInventory,
  ReplicaSetInventory,
  StatefulSetInventory,
} from "@homelab/api/workloads";
import type { PodSummary } from "@homelab/domain/pod";
import { assert } from "vitest";

import { readinessOf } from "../web/src/workloads/readiness.ts";
import {
  groupsOf,
  healthOf,
  inventoryOf,
  isOwnedRevision,
  matches,
} from "../web/src/workloads/workloads-model.ts";
import {
  decodeWorkloadsSearch,
  encodeWorkloadsSearch,
} from "../web/src/workloads/workloads-search.ts";
import { appStatusOf } from "../web/src/workloads/workloads-status.ts";

const pod = (options: {
  name: string;
  namespace?: string;
  uid?: string;
  ownerUid?: string;
  ownerName?: string;
  ownerController?: boolean;
  readyContainers?: number | null;
  restarts?: number | null;
}): PodSummary => ({
  created: "2026-12-01T00:00:00Z",
  name: options.name,
  namespace: options.namespace ?? "sandbox",
  nodeName: null,
  phase: "Running",
  readyContainers:
    options.readyContainers === undefined ? 1 : options.readyContainers,
  restarts: options.restarts === undefined ? 0 : options.restarts,
  totalContainers: 1,
  waitingReason: null,
  uid: options.uid ?? `${options.name}-pod-uid`,
  owners:
    options.ownerName === undefined
      ? []
      : [
          {
            controller: options.ownerController ?? true,
            kind: "ReplicaSet",
            name: options.ownerName,
            uid: options.ownerUid ?? null,
          },
        ],
});

it("groups by namespace, controller kind, name and UID, and keeps standalone pods explicit", () => {
  const groups = groupsOf([
    pod({ name: "first", ownerName: "api-rs", ownerUid: "uid-a" }),
    pod({ name: "second", ownerName: "api-rs", ownerUid: "uid-a" }),
    pod({ name: "third", ownerName: "api-rs", ownerUid: "uid-b" }),
    pod({ name: "manual" }),
    pod({ name: "orphaned", ownerName: "referenced", ownerController: false }),
    pod({ name: "manual", namespace: "agents" }),
  ]);
  assert.deepEqual(
    groups.map((group) => [
      group.namespace,
      group.kind,
      group.name,
      group.uid,
      group.pods.length,
    ]),
    [
      ["sandbox", "ReplicaSet", "api-rs", "uid-a", 2],
      ["sandbox", "ReplicaSet", "api-rs", "uid-b", 1],
      ["sandbox", "Standalone", "manual", "manual-pod-uid", 1],
      ["sandbox", "Unknown owner", "orphaned", "orphaned-pod-uid", 1],
      ["agents", "Standalone", "manual", "manual-pod-uid", 1],
    ]
  );
  const [firstGroup] = groups;
  assert.isDefined(firstGroup);
  assert.equal(matches(firstGroup, "api-rs", "sandbox"), true);
  assert.equal(matches(firstGroup, "api-rs", "agents"), false);
});

it("keeps missing readiness and restart observations unavailable in health", () => {
  const [group] = groupsOf([
    pod({ name: "pending", readyContainers: null, restarts: null }),
  ]);
  assert.isDefined(group);
  assert.equal(
    healthOf(group.pods),
    "1/1 running · container readiness unavailable · restart count unavailable"
  );
});

it("summarizes terminal, mixed and unknown Pod states without inflating active readiness", () => {
  const succeeded = { ...pod({ name: "done" }), phase: "Succeeded" as const };
  const failed = { ...pod({ name: "failed" }), phase: "Failed" as const };
  const active = pod({ name: "active" });
  const unknown = pod({ name: "unknown", readyContainers: null });

  assert.equal(appStatusOf([succeeded]), "Completed");
  assert.equal(
    appStatusOf([active, succeeded]),
    "1/1 active containers ready · 1 completed"
  );
  assert.equal(appStatusOf([failed, succeeded]), "1 failed · 1 completed");
  assert.equal(
    appStatusOf([unknown, succeeded]),
    "Readiness unavailable · 1 completed"
  );
  assert.equal(appStatusOf([]), "Status unknown");
});

it("restores encoded collection filters and ignores malformed route state", () => {
  const state = {
    dir: "desc" as const,
    filter: "api & worker",
    namespace: "sandbox",
    revisions: "all" as const,
    sort: "age" as const,
  };
  assert.deepEqual(decodeWorkloadsSearch(encodeWorkloadsSearch(state)), state);
  assert.deepEqual(decodeWorkloadsSearch("sort=unsupported&unknown=x"), {});
});

it("joins by namespace, kind and UID while retaining full ReplicaSet hashes and zero counts", () => {
  const deployments: DeploymentInventory[] = [
    {
      name: "api",
      namespace: "one",
      uid: "deployment-a",
      created: "2026-01-01T00:00:00Z",
      desiredReplicas: 0,
      generation: 3,
      strategy: "RollingUpdate",
      conditions: [
        {
          type: "Available",
          status: "False",
          reason: "MinimumReplicasUnavailable",
        },
      ],
    },
    {
      name: "api",
      namespace: "two",
      uid: "deployment-b",
      created: "2026-01-02T00:00:00Z",
      desiredReplicas: 2,
      generation: 1,
      strategy: "Recreate",
      conditions: [],
      readyReplicas: 0,
    },
  ];
  const replicaSets: ReplicaSetInventory[] = [
    {
      name: "api-abc123",
      namespace: "one",
      uid: "rs-a",
      owner: "api",
      ownerKind: "Deployment",
      ownerUid: "deployment-a",
      created: "2026-01-01T00:00:00Z",
      desiredReplicas: 0,
      conditions: [],
      selector: {
        matchLabels: { "pod-template-hash": "abc123" },
        matchExpressions: [],
      },
    },
  ];
  const groups = inventoryOf(deployments, replicaSets, [
    pod({
      name: "member",
      namespace: "one",
      ownerName: "api-abc123",
      ownerUid: "rs-a",
    }),
  ]);
  assert.equal(
    groups.some(
      (group) =>
        group.kind === "Deployment" &&
        group.name === "api" &&
        group.namespace === "one" &&
        group.pods.length === 0
    ),
    true
  );
  assert.equal(
    groups.some(
      (group) =>
        group.kind === "Deployment" &&
        group.name === "api" &&
        group.namespace === "two" &&
        group.pods.length === 0
    ),
    true
  );
  assert.equal(
    groups.some(
      (group) => group.name === "api-abc123" && group.kind === "ReplicaSet"
    ),
    true
  );
  const revision = groups.find((group) => group.kind === "ReplicaSet");
  assert.isDefined(revision);
  assert.equal(isOwnedRevision(revision, deployments), true);
  assert.equal(isOwnedRevision(revision, deployments.slice(1)), false);
  assert.equal(
    groups.find(
      (group) => group.namespace === "one" && group.kind === "Deployment"
    )?.deployment?.availableReplicas,
    undefined
  );
  assert.equal(
    groups.find(
      (group) => group.namespace === "one" && group.kind === "Deployment"
    )?.deployment?.desiredReplicas,
    0
  );
  assert.equal(
    groups.find(
      (group) => group.namespace === "two" && group.kind === "Deployment"
    )?.deployment?.readyReplicas,
    0
  );
});

it("reports missing and stopped StatefulSet replicas even without pods", () => {
  const set: StatefulSetInventory = {
    created: "2026-01-02T00:00:00Z",
    desiredReplicas: 3,
    name: "data",
    namespace: "work",
    readyReplicas: 0,
    uid: "statefulset-data",
  };
  const readiness = (changes: Partial<StatefulSetInventory>) => {
    const [group] = inventoryOf([], [], [], [{ ...set, ...changes }]);
    assert.isDefined(group);
    return readinessOf(group);
  };
  assert.include(readiness({}), {
    attention: true,
    label: "0 of 3 instances ready",
    note: "Below target",
  });
  assert.equal(readiness({ readyReplicas: 3 }).attention, false);
  assert.equal(readiness({ desiredReplicas: 0 }).label, "Scaled to zero");
});

it("distinguishes partial rollouts, stale status and intentionally stopped apps", () => {
  const deployment: DeploymentInventory = {
    conditions: [],
    created: "2026-01-02T00:00:00Z",
    desiredReplicas: 3,
    generation: 2,
    name: "api",
    namespace: "sandbox",
    observedGeneration: 2,
    strategy: "RollingUpdate",
  };
  const state = (changes: Partial<DeploymentInventory>) =>
    readinessOf({
      deployment: { ...deployment, ...changes },
      kind: "Deployment",
      name: "api",
      namespace: "sandbox",
      pods: [],
      uid: null,
    });
  assert.equal(state({}).label, "Readiness unknown");
  assert.equal(state({ readyReplicas: 3 }).label, "3 of 3 instances ready");
  assert.equal(
    state({ readyReplicas: 1, updatedReplicas: 2 }).note,
    "Updating"
  );
  assert.equal(state({ readyReplicas: 1 }).attention, true);
  assert.equal(
    state({ observedGeneration: 1, readyReplicas: 3 }).ready,
    undefined
  );
  assert.equal(
    state({ desiredReplicas: 0, readyReplicas: 0 }).label,
    "Scaled to zero"
  );
  assert.equal(
    state({ desiredReplicas: 0, readyReplicas: 1 }).label,
    "1 still ready"
  );
  assert.equal(state({ readyReplicas: 4 }).label, "4 ready · target 3");
  assert.equal(
    state({ conditions: [{ status: "False", type: "Progressing" }] }).note,
    "Rollout blocked"
  );
});
