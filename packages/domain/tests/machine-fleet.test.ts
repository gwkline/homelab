import {
  evaluateFleetSnapshot,
  simulateOfflineImpact,
} from "@homelab/domain/machine-fleet";
import type {
  MachineFleetHost,
  MachineFleetSnapshot,
} from "@homelab/domain/machine-fleet";
import { DateTime } from "effect";
import { describe, expect, it } from "vitest";

const generatedAt = "2026-12-01T10:00:00Z";
const now = DateTime.toEpochMillis(DateTime.makeUnsafe(generatedAt));
const unknownStorage = {
  capacityBytes: "unknown",
  freeBytes: "unknown",
  usedBytes: "unknown",
} as const;
const worker: MachineFleetHost = {
  actualRole: "worker",
  availability: "opportunistic",
  compute: {
    allocatableCpuCores: "unknown",
    allocatableMemoryBytes: "unknown",
    gpu: {
      allocatableDevices: 0,
      availableVramBytes: "unknown",
      installed: false,
      model: "Synthetic GPU label",
    },
    requestedCpuCores: "unknown",
    requestedMemoryBytes: "unknown",
  },
  declaredRole: "worker",
  draining: "unknown",
  enrollment: "enrolled",
  id: "desk-a",
  lastSeenAt: null,
  modelEligibility: { status: "unknown" },
  offlineImpact: {
    assessedAt: generatedAt,
    capacityBlockers: [],
    confirmedSurvivors: [
      {
        kind: "service",
        name: "Cluster API",
        reason: "The worker is not a voter.",
      },
    ],
    dependentRoutes: [],
    maintenanceBlockers: [],
    quorumImpact: {
      status: "single-server-risk",
      summary: "The worker is not a voter; only one voting server remains.",
      votingServersRemaining: 1,
      votingServersTotal: 1,
    },
    sameHostReplicas: [
      {
        detail: "Both replicas are on this host.",
        replicaCount: 2,
        workload: "Builder",
      },
    ],
    singleHostOrPinnedOutages: [
      {
        kind: "storage",
        name: "Local cache",
        reason: "Local only.",
        targetHref: "/storage",
      },
    ],
    unknowns: [],
  },
  storage: {
    physicalVolumes: unknownStorage,
    pvcs: unknownStorage,
    scratch: unknownStorage,
    system: unknownStorage,
  },
};
const snapshot: MachineFleetSnapshot = {
  generatedAt,
  hosts: [worker],
  maxAgeSeconds: 60,
  schemaVersion: "1",
};
const withHost = (host: MachineFleetHost) => ({ ...snapshot, hosts: [host] });
const server: MachineFleetHost = {
  ...worker,
  actualRole: "control-plane-server",
  availability: "always-on",
  declaredRole: "control-plane-server",
  id: "test-server",
};
const unresolved = { snapshot: null, status: "malformed" };

describe("Machines snapshot", () => {
  it("retains partial evidence and does not infer VRAM from a GPU label", () => {
    expect(evaluateFleetSnapshot(snapshot, now)).toEqual({
      snapshot,
      status: "ok",
    });
    expect(evaluateFleetSnapshot({ ...snapshot, hosts: [] }, now).status).toBe(
      "ok"
    );
  });

  it("reports expiry after the configured age", () => {
    expect(evaluateFleetSnapshot(snapshot, now + 60_000).status).toBe("ok");
    expect(evaluateFleetSnapshot(snapshot, now + 60_001)).toEqual({
      snapshot,
      status: "stale",
    });
  });

  it.each(["123456", "123456789"])(
    "accepts and preserves %s fractional second digits",
    (fraction) => {
      const timestamp = `2026-12-01T10:00:00.${fraction}Z`;
      const precise = {
        ...withHost({
          ...worker,
          lastSeenAt: timestamp,
          offlineImpact: { ...worker.offlineImpact, assessedAt: timestamp },
        }),
        generatedAt: timestamp,
      };
      expect(evaluateFleetSnapshot(precise, now)).toEqual({
        snapshot: precise,
        status: "ok",
      });
    }
  );

  it.each([
    null,
    { ...snapshot, schemaVersion: "2" },
    { ...snapshot, generatedAt: "2026-02-30T10:00:00Z" },
    { ...snapshot, maxAgeSeconds: 0 },
    { ...snapshot, hosts: [{ id: "desk-a" }] },
    { ...snapshot, hosts: [worker, worker] },
    {
      ...snapshot,
      hosts: [
        {
          ...worker,
          modelEligibility: { status: "unknown", privateRef: "bad" },
        },
      ],
    },
    withHost({ ...worker, id: "ab-cd-ef-00-11-22" }),
  ])("rejects malformed snapshot %#", (raw) => {
    expect(evaluateFleetSnapshot(raw, now)).toEqual(unresolved);
  });

  it.each([
    "machine 10.0.0.17",
    "machine fe80::ab",
    "machine fc00:0:1:2:3:4:5:6",
    "machine 00:aa:11:bb:22:cc",
    "mount /home/operator",
    "log /var/log/operator",
    "mount /mnt/cache",
    "settings /etc/config",
    "mount /opt/custom",
    "http://publisher.invalid",
    "https://publisher.invalid",
    "Bearer sample",
    "token=sample",
    "password=sample",
  ])("rejects sensitive published strings: %s", (reason) => {
    const host = {
      ...worker,
      modelEligibility: { ...worker.modelEligibility, reason },
    };
    expect(evaluateFleetSnapshot(withHost(host), now)).toEqual(unresolved);
  });

  it.each([
    "//publisher.invalid",
    "/%2Fpublisher.invalid",
    "/\\publisher.invalid",
    "/etc/config",
    "/storage?token=sample",
  ])("rejects unsafe impact links: %s", (targetHref) => {
    const host: MachineFleetHost = {
      ...worker,
      offlineImpact: {
        ...worker.offlineImpact,
        dependentRoutes: [
          { kind: "route", name: "Cache", reason: "Local only.", targetHref },
        ],
      },
    };
    expect(evaluateFleetSnapshot(withHost(host), now)).toEqual(unresolved);
  });
});

describe("offline preview", () => {
  const live = [
    { name: worker.id, ready: true },
    { name: server.id, ready: true },
  ];

  it("withdraws expired survivor claims even when the snapshot was just published", () => {
    const raw = {
      ...snapshot,
      generatedAt: "2026-12-01T10:01:00Z",
      hosts: [worker, server],
    };
    expect(evaluateFleetSnapshot(raw, now + 60_000)).toEqual({
      snapshot: raw,
      status: "ok",
    });
    const result = evaluateFleetSnapshot(raw, now + 60_001);
    expect(result.status).toBe("ok");
    const hosts = result.snapshot?.hosts ?? [];
    const host = hosts.find(({ id }) => id === worker.id);
    expect(host).toBeDefined();
    if (host === undefined) {
      return;
    }
    const impact = simulateOfflineImpact(host, hosts, live);
    expect(impact.confirmedSurvivors).toEqual([]);
    expect(impact.unknowns).toContainEqual(
      expect.objectContaining({ name: "Stale offline assessment" })
    );
    expect(impact.assessedAt).toBe(generatedAt);
  });

  it("shows the worker-only mode as single-server risk and preserves co-location", () => {
    const result = simulateOfflineImpact(worker, [worker, server], live);
    expect(result).toEqual(worker.offlineImpact);
    expect(result.quorumImpact.votingServersRemaining).toBe(1);
    expect(result.sameHostReplicas[0]?.replicaCount).toBe(2);
  });

  it("does not carry single-loss survival or spare capacity into a combined loss", () => {
    const result = simulateOfflineImpact(
      worker,
      [worker, server],
      [
        { name: worker.id, ready: true },
        { name: server.id, ready: false },
      ]
    );
    expect(result.confirmedSurvivors).toEqual([]);
    expect(result.quorumImpact.votingServersRemaining).toBe("unknown");
    expect(result.unknowns.map(({ name }) => name)).toEqual([
      "Combined-loss capacity",
      "Cluster API",
    ]);
    expect(simulateOfflineImpact(worker, [worker, server], live)).toEqual(
      worker.offlineImpact
    );
  });

  it("accounts for an unrecognized live machine without claiming its capacity", () => {
    const result = simulateOfflineImpact(
      worker,
      [worker, server],
      [...live, { name: "unknown-node", ready: true }]
    );
    expect(result.confirmedSurvivors).toEqual(
      worker.offlineImpact.confirmedSurvivors
    );
    expect(result.unknowns[0]?.name).toBe("Unrecognized live machines");
  });

  it("does not present stale live readiness as verified", () => {
    const assessedSafe: MachineFleetHost = {
      ...worker,
      offlineImpact: {
        ...worker.offlineImpact,
        quorumImpact: {
          ...worker.offlineImpact.quorumImpact,
          status: "safe",
          summary: "The voting servers can continue.",
        },
      },
    };
    const result = simulateOfflineImpact(
      assessedSafe,
      [assessedSafe, server],
      null
    );
    expect(result.confirmedSurvivors).toEqual([]);
    expect(result.unknowns[0]?.name).toBe("Live readiness");
    expect(result.quorumImpact).toMatchObject({
      status: "unknown",
      summary: "Quorum for current conditions has not been verified.",
    });
  });
});
