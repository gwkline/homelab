import { Result, Schema } from "effect";
import { describe, expect, it } from "vitest";

import { CapacityReport, SchedulingPolicy } from "../src/scheduling.ts";

describe("versioned scheduling contract", () => {
  const key = "work/StatefulSet/work-t3code";
  const policy = {
    schemaVersion: "1",
    workloads: {
      [key]: {
        workloadClass: "interactive-work",
        hardRestrictions: { trustBoundary: "work-t3", existingOnly: true },
        preferences: [],
      },
    },
  } as const;
  const report = {
    schemaVersion: "1",
    schedulerParity: false,
    current: {
      excludedHostId: null,
      schedulability: "fits",
      placement: {
        kind: "witness",
        replicas: [{ workload: key, replicaIndex: 0, hostId: "agent-1" }],
        remainingByHost: { "agent-1": { cpu: 100, memory: null } },
      },
      workloads: {
        [key]: {
          desiredReplicas: 1,
          outcome: "currently-ready",
          schedulability: "fits",
          observedReadyByHost: { "agent-1": 1 },
          observedCoLocated: false,
          witnessCoLocated: false,
          backendReadiness: "unknown",
          ingressReadiness: "unknown",
        },
      },
    },
    hostLoss: [
      {
        excludedHostId: "agent-1",
        schedulability: "does-not-fit",
        placement: { kind: "indeterminate", reason: "no-fit" },
        workloads: {},
      },
    ],
    disruptionBudgets: [
      {
        namespace: "work",
        name: "work",
        policy: "voluntary-disruption-only",
        minAvailable: 1,
      },
    ],
  } as const;

  it("round-trips policy, witnesses, indeterminate results and PDB notes", () => {
    expect(
      Result.map(
        Schema.decodeUnknownResult(SchedulingPolicy)(policy),
        Schema.encodeSync(SchedulingPolicy)
      )
    ).toEqual(Result.succeed(policy));
    expect(
      Result.map(
        Schema.decodeUnknownResult(CapacityReport)(report),
        Schema.encodeSync(CapacityReport)
      )
    ).toEqual(Result.succeed(report));
  });

  it("accepts an empty catalog but rejects invalid workload keys, versions, and scheduler parity claims", () => {
    const decodePolicy = Schema.decodeUnknownResult(SchedulingPolicy);
    const decodeReport = Schema.decodeUnknownResult(CapacityReport);
    expect(decodePolicy({ schemaVersion: "1", workloads: {} })).toEqual(
      Result.succeed({ schemaVersion: "1", workloads: {} })
    );
    expect(
      Result.isFailure(
        decodePolicy({
          ...policy,
          workloads: { unqualified: policy.workloads[key] },
        })
      )
    ).toBe(true);
    expect(
      Result.isFailure(decodeReport({ ...report, schemaVersion: "2" }))
    ).toBe(true);
    expect(
      Result.isFailure(decodeReport({ ...report, schedulerParity: true }))
    ).toBe(true);
  });
});
