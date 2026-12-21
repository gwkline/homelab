import type { TimelineEvent } from "@homelab/api/events";
import type { Pod } from "@homelab/domain/pod";
import { describe, expect, it } from "vitest";

import {
  exitLabel,
  warningEventsForPod,
} from "../web/src/pods/pod-diagnostics.ts";

const pod = (uid: string | null): Pod => ({
  conditions: [],
  containers: [],
  created: "2026-12-01T00:00:00Z",
  initContainers: [],
  labels: {},
  name: "crashy",
  namespace: "sandbox",
  nodeName: "agent-2",
  owners: [],
  phase: "Running",
  qosClass: null,
  uid,
});
const event = (patch: Partial<TimelineEvent> = {}): TimelineEvent => ({
  count: 2,
  firstObservedAt: "2026-12-01T00:00:00Z",
  involvedKind: "Pod",
  involvedName: "crashy",
  involvedNamespace: "sandbox",
  involvedUid: "current-uid",
  lastObservedAt: "2026-12-01T00:01:00Z",
  namespace: "sandbox",
  reason: "BackOff",
  type: "Warning",
  uid: "sandbox/event-1",
  ...patch,
});

describe("Pod diagnostics Event identity", () => {
  it("matches only warning Events for the exact Pod UID and namespace", () => {
    const events = [
      event(),
      event({ involvedUid: "old-uid", reason: "ImagePullBackOff" }),
      event({ involvedNamespace: "other" }),
      event({ type: "Normal" }),
    ];
    expect(warningEventsForPod(events, pod("current-uid"))).toEqual([
      events[0],
    ]);
  });

  it("does not associate name-only or absent identities with an instance", () => {
    expect(
      warningEventsForPod([event({ involvedUid: null })], pod("current-uid"))
    ).toEqual([]);
    expect(warningEventsForPod([event()], pod(null))).toBeNull();
    expect(warningEventsForPod([event()], null)).toBeNull();
  });
});

it("only attributes an exit to memory pressure when the reason confirms it", () => {
  expect(exitLabel({ exitCode: 137, reason: null })).toBe(
    "Stopped · exit code 137"
  );
  expect(exitLabel({ exitCode: 137, reason: "OOMKilled" })).toContain(
    "low memory"
  );
  expect(exitLabel({ exitCode: 0, reason: "Completed" })).toBe(
    "Completed · exit code 0"
  );
});
