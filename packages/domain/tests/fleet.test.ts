import { Result, Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  FleetInventory,
  FleetObservation,
  FleetTimestamp,
} from "../src/fleet.ts";

const observation = {
  id: "candidate-1",
  observedAt: "2026-07-01T12:00:00Z",
  reachable: "unknown",
  network: {
    connectionType: "unknown",
    dhcpReservation: "unknown",
    nicCount: "unknown",
    defaultRouteCount: "unknown",
    privateAddress: "192.0.2.10",
  },
  hardwareId: "private-hardware",
  k3s: { role: "none", version: "none" },
  allocatable: { cpuCores: null, memoryBytes: "unknown" },
  gpu: {
    installed: "unknown",
    allocatableDevices: "unknown",
    pluginReady: "unknown",
  },
  filesystems: [
    {
      filesystemId: "disk-a",
      approvedUse: "unknown",
      mountStatus: "unknown",
      freeBytes: "unknown",
      localVolumeTies: [],
      mountPath: "/private/mount",
    },
  ],
  timeSync: "unknown",
};

describe("fleet evidence schemas", () => {
  const decodeObservation = Schema.decodeUnknownResult(FleetObservation);
  const decodeInventory = Schema.decodeUnknownResult(FleetInventory);

  it("preserves unknown measurements and accepts explicit private evidence", () => {
    expect(
      Result.getOrThrow(
        decodeObservation({ schemaVersion: "1", hosts: [observation] })
      ).hosts
    ).toEqual([observation]);
  });

  it("represents an empty declaration independently of observations", () => {
    expect(
      Result.getOrThrow(
        Schema.decodeResult(FleetInventory)({ schemaVersion: "1", hosts: [] })
      ).hosts
    ).toEqual([]);
    expect(
      Result.isFailure(
        decodeInventory({ schemaVersion: "1", hosts: [observation] })
      )
    ).toBe(true);
  });

  it.each([
    { schemaVersion: "2", hosts: [observation] },
    { schemaVersion: "1", hosts: [{ ...observation, id: "192.0.2.10" }] },
    {
      schemaVersion: "1",
      hosts: [{ ...observation, id: "aa-bb-cc-dd-ee-ff" }],
    },
    {
      schemaVersion: "1",
      hosts: [
        { ...observation, allocatable: { cpuCores: 4, memoryBytes: -1 } },
      ],
    },
    {
      schemaVersion: "1",
      hosts: [
        {
          ...observation,
          gpu: { ...observation.gpu, allocatableDevices: 0.5 },
        },
      ],
    },
  ])("rejects invalid observations ($schemaVersion)", (input) => {
    expect(Result.isFailure(decodeObservation(input))).toBe(true);
  });

  it("requires an ISO timestamp with an explicit offset and a valid calendar date", () => {
    const isTimestamp = Schema.is(FleetTimestamp);
    expect(isTimestamp("2026-07-01T13:00:00+01:00")).toBe(true);
    for (const invalid of [
      "2026-07-01",
      "2026-07-01T13:00:00",
      "2026-02-30T12:00:00Z",
      "2026-07-01T24:00:00Z",
    ]) {
      expect(isTimestamp(invalid)).toBe(false);
    }
  });

  it.each(["2026-07-01T13:00:00.123456Z", "2026-07-01T13:00:00.123456789Z"])(
    "preserves the original precision in evidence timestamp %s",
    (observedAt) => {
      const decoded = Result.getOrThrow(
        decodeObservation({
          hosts: [{ ...observation, observedAt }],
          schemaVersion: "1",
        })
      );
      expect(decoded.hosts[0]?.observedAt).toBe(observedAt);
    }
  );
});
