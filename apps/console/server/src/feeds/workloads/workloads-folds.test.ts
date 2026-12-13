import { it } from "@effect/vitest";
import { assert } from "vitest";

import { foldWorkloadResources } from "./workloads-state.ts";

const row = (namespace: string, name: string, uid: string) => ({
  name,
  namespace,
  uid,
});

it("keeps identical workload names in separate namespaces", () => {
  const rows = foldWorkloadResources(new Map(), {
    type: "SYNC",
    values: [row("agents", "api", "uid-a"), row("sandbox", "api", "uid-b")],
  });
  assert.equal(rows.size, 2);
  assert.equal(rows.get("agents/api")?.uid, "uid-a");
  assert.equal(rows.get("sandbox/api")?.uid, "uid-b");
});

it("ignores a stale deletion after a same-name resource was recreated", () => {
  const current = new Map([["agents/api", row("agents", "api", "new-uid")]]);
  const next = foldWorkloadResources(current, {
    type: "DELETED",
    value: row("agents", "api", "old-uid"),
  });
  assert.equal(next, current);
  assert.equal(next.get("agents/api")?.uid, "new-uid");
});

it("preserves a known zero and does not invent counts in inventory projections", () => {
  type Workload = ReturnType<typeof row> & { desiredReplicas?: number };
  const zero: Workload = {
    ...row("agents", "api", "uid-a"),
    desiredReplicas: 0,
  };
  const missing: Workload = row("agents", "worker", "uid-b");
  const rows = foldWorkloadResources(new Map(), {
    type: "SYNC",
    values: [zero, missing],
  });
  assert.equal(rows.get("agents/api")?.desiredReplicas, 0);
  assert.equal("desiredReplicas" in (rows.get("agents/worker") ?? {}), false);
});
