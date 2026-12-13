import { it } from "@effect/vitest";
import type { PodSummary } from "@homelab/domain/pod";
import { assert } from "vitest";

import {
  namespaceFreshness,
  namespaceGroupsOf,
} from "../web/src/namespaces/namespace-data.ts";

const pod = (
  namespace: string,
  name: string,
  phase: PodSummary["phase"],
  readyContainers: number | null,
  restarts: number | null
): PodSummary => ({
  created: "2026-12-01T08:00:00Z",
  name,
  namespace,
  nodeName: null,
  phase,
  readyContainers,
  restarts,
  totalContainers: 1,
  waitingReason: null,
});

it("labels live, reconnecting, and denied namespace data separately", () => {
  assert.equal(namespaceFreshness("live"), "Live");
  assert.equal(namespaceFreshness("reconnecting"), "Stale · reconnecting");
  assert.equal(
    namespaceFreshness("permission-denied"),
    "Access denied · showing last observed pods"
  );
});

it("groups only observed pod namespaces and retains unknown readiness and restart totals", () => {
  const groups = namespaceGroupsOf([
    pod("agents", "panel", "Running", 1, 2),
    pod("agents", "pending", "Pending", null, null),
    pod("sandbox", "crashy", "Failed", 0, 7),
  ]);

  assert.deepEqual([...groups.keys()], ["agents", "sandbox"]);
  assert.deepEqual(groups.get("agents"), {
    failed: 0,
    pending: 1,
    pods: 2,
    ready: 1,
    readyUnknown: 1,
    restarts: null,
    restartTotalsUnknown: 1,
  });
  assert.deepEqual(groups.get("sandbox"), {
    failed: 1,
    pending: 0,
    pods: 1,
    ready: 0,
    readyUnknown: 0,
    restarts: 7,
    restartTotalsUnknown: 0,
  });
});
