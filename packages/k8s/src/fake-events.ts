import type { Event } from "@homelab/domain/event";

// The fixture keeps one repeated Pod warning and one cluster-scoped Node
// warning so timeline links and the occurrence fold have stable examples.
export const eventFixtures: readonly Event[] = [
  {
    count: 35,
    created: "2026-12-06T14:30:00Z",
    firstSeen: "2026-12-06T14:30:00Z",
    involvedObject: { kind: "Pod", name: "crashy", namespace: "sandbox" },
    lastSeen: "2026-12-08T10:12:00Z",
    message: "Fixture detail is intentionally not shown in the timeline.",
    name: "crashy.1823a1b2c3d4e5f6",
    namespace: "sandbox",
    reason: "BackOff",
    reportingComponent: "kubelet",
    type: "Warning",
  },
  {
    count: 3,
    created: "2026-12-08T23:41:02Z",
    firstSeen: "2026-12-08T23:41:02Z",
    involvedObject: { kind: "Node", name: "agent-2", namespace: null },
    lastSeen: "2026-12-09T00:02:10Z",
    message: "Fixture detail is intentionally not shown in the timeline.",
    name: "agent-2.1823a1b2c3d4e5f9",
    namespace: "default",
    reason: "NodeNotReady",
    reportingComponent: "node-controller",
    type: "Warning",
  },
];
