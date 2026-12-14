import type { NodeEvent, PodEvent } from "./errors.ts";
import { machineFixture as makeMachineFixture } from "./fake-namespaces.ts";
import { podFixture } from "./fake-pod.ts";

const initialNodes: readonly NodeEvent[] = [
  {
    type: "SYNC",
    values: [
      makeMachineFixture("server", true),
      makeMachineFixture("agent-1", true, { cores: 16, memoryGiB: 32 }),
      makeMachineFixture("agent-2", true, { cores: 16, memoryGiB: 32 }),
      // NotReady: the alarm state the list must headline.
      makeMachineFixture("agent-3", false, { cores: 8, memoryGiB: 16 }),
      makeMachineFixture("build-1", true, { cores: 16, memoryGiB: 32 }),
    ],
  },
  {
    type: "MODIFIED",
    value: {
      ...makeMachineFixture("agent-1", true, { cores: 16, memoryGiB: 32 }),
      cordoned: true,
    },
  },
];
const initialPods: readonly PodEvent[] = [
  {
    type: "SYNC",
    values: [
      podFixture(
        "panel",
        "agents",
        "server",
        "Running",
        null,
        0,
        "2026-11-02T09:00:00Z"
      ),
      podFixture(
        "knowledge-retrieval",
        "agents",
        "server",
        "Running",
        null,
        2,
        "2026-11-05T09:00:00Z"
      ),
      podFixture(
        "worker-x",
        "sandbox",
        "agent-2",
        "Running",
        null,
        0,
        "2026-12-01T08:00:00Z"
      ),
      // A crash-looping container: the pod phase stays Running, the
      // container waits, and it has actually restarted to get there.
      podFixture(
        "crashy",
        "sandbox",
        "agent-2",
        "Running",
        "CrashLoopBackOff",
        4,
        "2026-12-06T14:00:00Z",
        {
          exitCode: 1,
          finishedAt: "2026-12-06T14:03:11Z",
          reason: "Error",
          startedAt: "2026-12-06T14:00:01Z",
        }
      ),
      podFixture(
        "recovered",
        "sandbox",
        "agent-2",
        "Running",
        null,
        1,
        "2026-12-07T03:00:00Z",
        {
          exitCode: 137,
          finishedAt: "2026-12-07T03:02:03Z",
          reason: "OOMKilled",
          startedAt: "2026-12-07T03:00:01Z",
        }
      ),
      // A finished job: a normal state, not a warning.
      podFixture(
        "done-job",
        "sandbox",
        "agent-2",
        "Succeeded",
        null,
        0,
        "2026-12-07T03:00:00Z"
      ),
      podFixture(
        "builder-7",
        "sandbox",
        "build-1",
        "Running",
        null,
        1,
        "2026-12-08T02:00:00Z"
      ),
      podFixture(
        "mixed-ready",
        "sandbox",
        "build-1",
        "Running",
        null,
        0,
        "2026-12-08T04:00:00Z"
      ),
      podFixture(
        "panel",
        "sandbox",
        null,
        "Pending",
        null,
        0,
        "2026-12-09T04:00:00Z"
      ),
      ...Array.from({ length: 26 }, (_, index) =>
        podFixture(
          `pending-${String(index).padStart(2, "0")}`,
          "sandbox",
          null,
          "Pending",
          null,
          0,
          "2026-12-10T04:00:00Z"
        )
      ),
    ],
  },
];
export { initialNodes, initialPods };
