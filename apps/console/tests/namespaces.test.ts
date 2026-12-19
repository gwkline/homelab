import { it } from "@effect/vitest";
import type { Namespace } from "@homelab/domain/namespace";
import type { PodSummary } from "@homelab/domain/pod";
import { assert } from "vitest";

import {
  compareNamespaceRows,
  isNamespaceColumn,
  namespaceMatches,
  namespaceRows,
} from "../web/src/namespaces/namespace-data.ts";

const ns = (
  name: string,
  phase: Namespace["phase"] = "Active",
  labels: Record<string, string> = {}
): Namespace => ({
  created: "2026-12-01T08:00:00Z",
  name,
  phase,
  labels,
  podSecurity: { audit: null, enforce: null, warn: null },
});
const pod = (namespace: string, name: string): PodSummary => ({
  created: "2026-12-01T08:00:00Z",
  name,
  namespace,
  nodeName: null,
  phase: "Running",
  readyContainers: 1,
  restarts: 0,
  totalContainers: 1,
  waitingReason: null,
});
it("keeps empty namespaces and distinguishes a missing pod snapshot from an observed empty one", () => {
  const rows = namespaceRows([ns("empty")], [], []);
  assert.equal(rows[0]?.pods, 0);
  assert.equal(rows[0]?.services, 0);
  const [unknown] = namespaceRows([ns("empty")], null, null);
  assert.equal(unknown?.pods, null);
  assert.equal(unknown?.services, null);
});
it("counts same-named resources only inside their own namespace", () => {
  const rows = namespaceRows(
    [ns("a"), ns("b")],
    [pod("a", "shared"), pod("b", "shared")],
    []
  );
  assert.deepEqual(
    rows.map((row) => row.pods),
    [1, 1]
  );
});
it("filters on phase and allowlisted label text, preserves old sort URLs, and sorts with unavailable counts last", () => {
  assert.isFalse(isNamespaceColumn("restarts"));
  assert.isTrue(isNamespaceColumn("labels"));
  const rows = namespaceRows(
    [
      ns("active", "Active", { "app.kubernetes.io/name": "web" }),
      ns("deleting", "Terminating"),
    ],
    null,
    null
  );
  assert.equal(
    rows.filter((row) => namespaceMatches(row, "name=web", "")).length,
    1
  );
  assert.equal(
    rows.filter((row) => namespaceMatches(row, "", "Terminating")).length,
    1
  );
  const [first, second] = rows;
  assert.isDefined(first);
  assert.isDefined(second);
  assert.equal(compareNamespaceRows(first, second, "pods", 1), 0);
  assert.ok(compareNamespaceRows({ ...first, pods: 1 }, second, "pods", 1) < 0);
});

it("counts phases independently of readiness and leaves incomplete readiness unknown", () => {
  const running = pod("a", "api");
  const pending = { ...pod("a", "worker"), phase: "Pending" as const };
  const failed = {
    ...pod("a", "task"),
    phase: "Failed" as const,
    readyContainers: 0,
  };
  const [row] = namespaceRows([ns("a")], [running, pending, failed], []);
  assert.equal(row?.ready, 2);
  assert.equal(row?.pending, 1);
  assert.equal(row?.failed, 1);
  const [partial] = namespaceRows(
    [ns("a")],
    [running, { ...pending, readyContainers: null }],
    null
  );
  assert.equal(partial?.ready, 1);
  assert.equal(partial?.unknownReadiness, 1);
  const [missing] = namespaceRows(
    [ns("a")],
    [{ ...pending, readyContainers: null }],
    []
  );
  assert.equal(missing?.ready, null);
  assert.equal(partial?.pending, 1);
  assert.equal(partial?.services, null);
});
