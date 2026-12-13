import type { Event } from "@homelab/domain/event";

// The Events of the fixture world, projected exactly as the console's decoder
// projects a live object: the recurring BackOff on the crashy pod, the
// scheduler's success and refusal for the buffer workloads, and a node
// condition about a cluster-scoped Node. Counts the API has not aggregated
// stay absent, and each observation time stands on its own.
export const EVENTS: readonly Event[] = [
  {
    count: 35,
    created: "2026-12-06T14:30:00Z",
    firstSeen: "2026-12-06T14:30:00Z",
    involvedObject: { kind: "Pod", name: "crashy", namespace: "sandbox" },
    lastSeen: "2026-12-08T10:12:00Z",
    message: "Back-off restarting failed container=app pod=crashy_sandbox",
    name: "crashy.1823a1b2c3d4e5f6",
    namespace: "sandbox",
    reason: "BackOff",
    reportingComponent: "kubelet",
    type: "Warning",
  },
  {
    created: "2026-12-08T02:00:01Z",
    firstSeen: "2026-12-08T02:00:01Z",
    involvedObject: { kind: "Pod", name: "builder-7", namespace: "sandbox" },
    lastSeen: null,
    message: "Successfully assigned sandbox/builder-7 to build-1",
    name: "builder-7.1830a1b2c3d4e5f7",
    namespace: "sandbox",
    reason: "Scheduled",
    reportingComponent: "default-scheduler",
    type: "Normal",
  },
  {
    count: 4,
    created: "2026-12-08T04:00:00Z",
    firstSeen: "2026-12-08T04:00:00Z",
    involvedObject: { kind: "Pod", name: "builder-8", namespace: "sandbox" },
    lastSeen: "2026-12-08T04:05:00Z",
    message: "Pulling image ghcr.io/gwkline/homelab/factory/worker:latest",
    name: "builder-8.1823a1b2c3d4e5f8",
    namespace: "sandbox",
    reason: "Pulling",
    reportingComponent: "kubelet",
    type: "Normal",
  },
  {
    count: 3,
    created: "2026-12-08T23:41:02Z",
    firstSeen: "2026-12-08T23:41:02Z",
    // A Node is cluster-scoped: the event lives in default, the object has no
    // namespace of its own.
    involvedObject: { kind: "Node", name: "agent-2", namespace: null },
    lastSeen: "2026-12-09T00:02:10Z",
    message: "Node agent-2 status is now: NodeNotReady",
    name: "agent-2.1823a1b2c3d4e5f9",
    namespace: "default",
    reason: "NodeNotReady",
    reportingComponent: "node-controller",
    type: "Warning",
  },
  {
    created: "2026-12-01T08:00:02Z",
    firstSeen: "2026-12-01T08:00:02Z",
    involvedObject: { kind: "Pod", name: "worker-x", namespace: "sandbox" },
    lastSeen: null,
    message: "Successfully assigned sandbox/worker-x to agent-2",
    name: "worker-x.1830a1b2c3d4e5fa",
    namespace: "sandbox",
    reason: "Scheduled",
    reportingComponent: "default-scheduler",
    type: "Normal",
  },
];
