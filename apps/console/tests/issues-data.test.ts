import type { PodSummary } from "@homelab/domain/pod";
import { describe, expect, it } from "vitest";

import {
  emptyMessage,
  reasonOf,
  issueKindsOf,
  issueSummaryOf,
  matchesPodIssue,
  podIssuesOf,
} from "../web/src/issues/issues-data.ts";
import { AppRoute } from "../web/src/registry/routes.ts";
import { showIssuesInNav } from "../web/src/shell/workspace-state.ts";

const pod = (patch: Partial<PodSummary> = {}): PodSummary => ({
  created: "2026-01-01T00:00:00Z",
  name: "example",
  namespace: "sandbox",
  nodeName: "node-1",
  phase: "Running",
  readyContainers: 1,
  restarts: 0,
  totalContainers: 1,
  waitingReason: null,
  ...patch,
});

describe("Pod issue projection", () => {
  it("shows the Issues destination when a current symptom is observed", () => {
    const at = "2026-01-01T00:00:00Z";
    const route = AppRoute.Overview({});
    const observed = { asOf: at, state: "live" as const };
    const snapshot = {
      lastUpdatedAt: at,
      since: null,
      status: "live" as const,
    };
    expect(
      showIssuesInNav(route, { ...observed, data: { ...snapshot, pods: [] } })
    ).toBe(false);
    expect(
      showIssuesInNav(route, {
        ...observed,
        data: { ...snapshot, pods: [pod({ restarts: 5 })] },
      })
    ).toBe(false);
    expect(
      showIssuesInNav(route, {
        ...observed,
        data: { ...snapshot, pods: [pod({ phase: "Failed" })] },
      })
    ).toBe(true);
    const denied = { asOf: null, data: null, state: "denied" as const };
    expect(showIssuesInNav(route, denied)).toBe(false);
    expect(showIssuesInNav(AppRoute.Issues({}), denied)).toBe(true);
  });

  it("keeps active failure, unscheduled, and unready signals distinct", () => {
    expect(
      issueKindsOf(
        pod({
          waitingReason: "CrashLoopBackOff",
          readyContainers: 0,
          restarts: 3,
        })
      )
    ).toEqual(["unhealthy", "unready"]);
    expect(
      issueKindsOf(
        pod({ phase: "Pending", nodeName: null, readyContainers: null })
      )
    ).toEqual(["unscheduled"]);
    expect(issueKindsOf(pod({ phase: "Failed" }))).toEqual(["unhealthy"]);
  });

  it("ignores terminal success, historical restarts, unknown readiness and harmless waiting", () => {
    expect(
      issueKindsOf(
        pod({
          waitingReason: "ContainerCreating",
          readyContainers: null,
          restarts: null,
        })
      )
    ).toEqual([]);
    expect(
      issueKindsOf(pod({ totalContainers: 0, readyContainers: null }))
    ).toEqual([]);
    expect(
      issueKindsOf(pod({ phase: "Succeeded", readyContainers: 0, restarts: 9 }))
    ).toEqual([]);
    expect(issueKindsOf(pod({ restarts: 9 }))).toEqual([]);
  });

  it("summarizes current signals once in plain language", () => {
    const [crashy] = podIssuesOf([
      pod({ name: "crashy", waitingReason: "CrashLoopBackOff", restarts: 4 }),
    ]);
    const [unready] = podIssuesOf([
      pod({ name: "unready", readyContainers: 1, totalContainers: 2 }),
    ]);
    expect(crashy).toBeDefined();
    expect(unready).toBeDefined();
    if (crashy === undefined || unready === undefined) {
      return;
    }
    expect(issueSummaryOf(crashy)).toBe("Keeps restarting after exiting");
    expect(issueSummaryOf(unready)).toBe("1 of 2 containers ready");
    expect(
      matchesPodIssue(unready, {
        filter: "1 of 2 containers ready",
        namespace: undefined,
        status: undefined,
      })
    ).toBe(true);
  });

  it("matches namespace, search and a combined issue filter", () => {
    const [issue] = podIssuesOf([
      pod({
        name: "api-crashy",
        waitingReason: "CrashLoopBackOff",
        restarts: 2,
      }),
    ]);
    expect(issue).toBeDefined();
    if (issue === undefined) {
      return;
    }
    expect(
      matchesPodIssue(issue, {
        filter: "CRASH",
        namespace: "sandbox",
        status: "unhealthy",
      })
    ).toBe(true);
    expect(
      matchesPodIssue(issue, {
        filter: "other",
        namespace: "sandbox",
        status: undefined,
      })
    ).toBe(false);
    expect(
      matchesPodIssue(issue, {
        filter: "",
        namespace: "default",
        status: undefined,
      })
    ).toBe(false);
  });
});

it("counts overlapping signals once by primary symptom", () => {
  const issues = podIssuesOf([
    pod({ readyContainers: 0, waitingReason: "CrashLoopBackOff" }),
    pod({ nodeName: null, phase: "Pending", readyContainers: 0 }),
    pod({ readyContainers: 0, waitingReason: "ImagePullBackOff" }),
    pod({ restarts: 31 }),
  ]);
  expect(issues.map(reasonOf)).toEqual(["restarting", "machine", "image"]);
});
it("limits empty-state claims to observed data", () => {
  expect(emptyMessage(0, true)).toBe(
    "No issues detected in observed instances."
  );
  expect(emptyMessage(0, false)).toBe(
    "No issues were reported at the last check."
  );
  expect(emptyMessage(1, true)).toMatch(/No matching issues/u);
});
