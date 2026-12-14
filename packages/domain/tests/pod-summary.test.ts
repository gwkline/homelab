import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { Pod, podSummaryOf } from "../src/pod.ts";

const decode = Schema.decodeUnknownResult(Pod);

it("keeps restart totals unavailable when container counters are absent", () => {
  const pod = Result.getOrThrow(
    decode({
      containers: [
        {
          image: "fixture",
          name: "main",
          previousTermination: null,
          ready: null,
          resources: {
            limits: { cpuCores: null, memoryBytes: null },
            requests: { cpuCores: null, memoryBytes: null },
          },
          restarts: null,
          state: null,
        },
      ],
      conditions: [],
      created: "2026-12-01T08:00:00Z",
      initContainers: [],
      labels: {},
      name: "pending",
      namespace: "sandbox",
      nodeName: null,
      owners: [],
      phase: "Pending",
      qosClass: null,
      uid: null,
    })
  );
  assert.isNull(podSummaryOf(pod).restarts);
});

it("sums known restart counters", () => {
  const pod = Result.getOrThrow(
    decode({
      containers: [
        {
          image: "fixture",
          name: "main",
          previousTermination: null,
          ready: true,
          resources: {
            limits: { cpuCores: null, memoryBytes: null },
            requests: { cpuCores: null, memoryBytes: null },
          },
          restarts: 2,
          state: { _tag: "Running", startedAt: "2026-12-01T08:00:00Z" },
        },
        {
          image: "fixture",
          name: "sidecar",
          previousTermination: null,
          ready: true,
          resources: {
            limits: { cpuCores: null, memoryBytes: null },
            requests: { cpuCores: null, memoryBytes: null },
          },
          restarts: 3,
          state: { _tag: "Running", startedAt: "2026-12-01T08:00:00Z" },
        },
      ],
      conditions: [],
      created: "2026-12-01T08:00:00Z",
      initContainers: [],
      labels: {},
      name: "known",
      namespace: "sandbox",
      nodeName: "agent-1",
      owners: [],
      phase: "Running",
      qosClass: null,
      uid: null,
    })
  );
  assert.equal(podSummaryOf(pod).restarts, 5);
});
