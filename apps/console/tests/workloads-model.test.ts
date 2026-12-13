import { it } from "@effect/vitest";
import type { PodSummary } from "@homelab/domain/pod";
import { assert } from "vitest";

import {
  groupsOf,
  healthOf,
  matches,
} from "../web/src/workloads/workloads-model.ts";
import {
  decodeWorkloadsSearch,
  encodeWorkloadsSearch,
} from "../web/src/workloads/workloads-search.ts";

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

it("restores encoded collection filters and ignores malformed route state", () => {
  const state = {
    dir: "desc" as const,
    filter: "api & worker",
    namespace: "sandbox",
    sort: "age" as const,
  };
  assert.deepEqual(decodeWorkloadsSearch(encodeWorkloadsSearch(state)), state);
  assert.deepEqual(decodeWorkloadsSearch("sort=unsupported&unknown=x"), {});
});
