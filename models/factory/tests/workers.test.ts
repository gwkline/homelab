import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { expect, test } from "vitest";

import type { WorkerJob } from "../src/coordinator.ts";
import {
  adaptFleetHostToWorkerCandidate,
  EnrolledWorkerSchema,
  evaluateWorkerEligibility,
  InMemoryWorkerInventory,
  WorkerInventory,
} from "../src/workers.ts";

const now = 60_001;
const job: WorkerJob = {
  backend: "cuda",
  enqueuedAt: 0,
  id: "job",
  minMemoryGb: 8,
  taskId: "smoke-synthetic",
};
const worker = {
  acceleratorKind: "local-cuda",
  activeJobs: 0,
  approved: true,
  freeMemoryGb: 10,
  gpuOccupied: false,
  heartbeatAt: now,
  hostId: "fixture-host",
  hostKind: "standalone",
  id: "fixture-worker",
  maxConcurrency: 1,
  memoryType: "dedicated-vram",
  online: true,
  permittedTasks: ["smoke-synthetic"],
  physicalDeviceId: "fixture-device",
  provider: "local",
  reservedMemoryGb: 2,
  runtime: "cuda",
  servingHandoff: "none",
  state: "active",
  totalMemoryGb: 12,
} as const;

const decoded = Schema.decodeSync(EnrolledWorkerSchema)(worker);
const policy = { maxHeartbeatAgeMs: 60_000 };

test("admits a verified CUDA worker at its reserved-memory boundary", () => {
  expect(evaluateWorkerEligibility(decoded, job, now, policy)).toEqual({
    eligible: true,
    reasons: [],
  });
  expect(decoded.permittedDataClasses).toEqual(["synthetic"]);
});

test("reports combined capacity, memory, runtime, trust and handoff blockers", () => {
  expect(
    evaluateWorkerEligibility(
      {
        ...decoded,
        acceleratorKind: "none",
        activeJobs: 1,
        approved: false,
        freeMemoryGb: 5,
        gpuOccupied: true,
        heartbeatAt: 0,
        memoryType: "host-ram",
        online: false,
        permittedTasks: [],
        provider: "paid-cloud",
        runtime: "cpu",
        servingHandoff: "unavailable",
        state: "maintenance",
      },
      { ...job, dataClass: "work" },
      now,
      { ...policy, deviceLeased: true }
    )
  ).toEqual({
    eligible: false,
    reasons: [
      "UNAPPROVED",
      "OFFLINE",
      "STALE_HEARTBEAT",
      "MAINTENANCE",
      "INCOMPATIBLE_BACKEND",
      "UNVERIFIED_MEMORY_TYPE",
      "INSUFFICIENT_FREE_MEMORY",
      "GPU_OCCUPIED",
      "CONCURRENCY_LIMIT",
      "SERVING_HANDOFF_UNAVAILABLE",
      "UNPERMITTED_TASK",
      "UNPERMITTED_DATA_CLASS",
      "EXTERNAL_PROVIDER_FORBIDDEN",
      "DEVICE_LEASED",
    ],
  });
  expect(
    evaluateWorkerEligibility(
      { ...decoded, heartbeatAt: now + 1, state: "disabled" },
      { ...job, dataClass: "family" },
      now,
      policy
    ).reasons
  ).toEqual(["STALE_HEARTBEAT", "DISABLED", "UNPERMITTED_DATA_CLASS"]);
});

test("rejects raw addresses, MAC-like IDs and external providers at enrollment", () => {
  const decode = Schema.decodeUnknownResult(EnrolledWorkerSchema);
  for (const physicalDeviceId of [
    "",
    "192.0.2.1",
    "fe80::1",
    "aa-bb-cc-dd-ee-ff",
    "aabbccddeeff",
  ]) {
    expect(decode({ ...worker, physicalDeviceId })._tag).toBe("Failure");
  }
  expect(decode({ ...worker, provider: "paid-cloud" })._tag).toBe("Failure");
  expect(decode({ ...worker, freeMemoryGb: 16 })._tag).toBe("Failure");
});

it.effect(
  "keeps heartbeat updates local to telemetry and rejects identity changes or older observations",
  () =>
    Effect.gen(function* testInventory() {
      const inventory = yield* WorkerInventory;
      expect(yield* inventory.listWorkers).toEqual([]);
      expect(
        (yield* Effect.result(inventory.setGpuOccupied(worker.id, true)))._tag
      ).toBe("Failure");
      yield* inventory.upsertWorker(worker);
      yield* inventory.setGpuOccupied(worker.id, true);
      expect(yield* inventory.getWorker(worker.id)).toMatchObject({
        gpuOccupied: true,
      });
      expect(
        (yield* Effect.result(
          inventory.upsertWorker({
            ...worker,
            physicalDeviceId: "other-device",
          })
        ))._tag
      ).toBe("Failure");
      expect(
        (yield* Effect.result(
          inventory.recordHeartbeat(worker.id, {
            ...worker,
            heartbeatAt: now - 1,
          })
        ))._tag
      ).toBe("Failure");
      const telemetry = {
        ...worker,
        heartbeatAt: now + 1,
        online: false,
        approved: false,
        state: "disabled",
      };
      expect(
        yield* inventory.recordHeartbeat(worker.id, telemetry)
      ).toMatchObject({
        approved: true,
        heartbeatAt: now + 1,
        online: false,
        state: "active",
      });
    }).pipe(Effect.provide(InMemoryWorkerInventory))
);

const fleetHost = {
  eligibility: { modelJobs: { eligible: true, reasons: [] } },
  id: "fleet-host",
  intent: {
    approvedRoles: ["model-jobs"],
    pinnedExceptions: [],
    state: "enabled",
    workloadTrustBoundaries: ["general"],
  },
  observed: {
    gpu: { allocatableDevices: 1, installed: true, pluginReady: true },
    k3s: { role: "worker" },
    observedAt: new Date(now).toISOString(),
    reachable: true,
  },
} as const;

it.effect(
  "adapts fleet capabilities without equating local CUDA and the schedulable GPU",
  () =>
    Effect.gen(function* testFleetAdapter() {
      const schedulable = {
        ...worker,
        acceleratorKind: "schedulable-gpu",
      } as const;
      expect(
        yield* adaptFleetHostToWorkerCandidate(fleetHost, schedulable)
      ).toMatchObject({
        acceleratorKind: "schedulable-gpu",
        approved: true,
        heartbeatAt: now,
        hostId: "fleet-host",
        hostKind: "k3s",
        online: true,
      });
      const standalone = {
        ...fleetHost,
        eligibility: {
          modelJobs: {
            eligible: false,
            reasons: ["MISSING_GPU_PLUGIN", "NO_ALLOCATABLE_GPU"],
          },
        },
        observed: {
          ...fleetHost.observed,
          gpu: { allocatableDevices: 0, installed: true, pluginReady: false },
          k3s: { role: "none" },
        },
      } as const;
      expect(
        yield* adaptFleetHostToWorkerCandidate(standalone, worker)
      ).toMatchObject({
        acceleratorKind: "local-cuda",
        approved: true,
        hostKind: "standalone",
      });
      expect(
        yield* adaptFleetHostToWorkerCandidate(standalone, schedulable)
      ).toMatchObject({ approved: false });
      expect(
        yield* adaptFleetHostToWorkerCandidate(
          {
            ...fleetHost,
            intent: {
              ...fleetHost.intent,
              workloadTrustBoundaries: ["general", "untrusted"],
            },
          },
          worker
        )
      ).toMatchObject({ approved: false });
      expect(
        yield* adaptFleetHostToWorkerCandidate(
          {
            ...fleetHost,
            intent: { ...fleetHost.intent, pinnedExceptions: ["gpu"] },
          },
          worker
        )
      ).toMatchObject({ servingHandoff: "unavailable" });
      expect(
        yield* adaptFleetHostToWorkerCandidate(
          { ...fleetHost, observed: null },
          worker
        )
      ).toMatchObject({ approved: false, online: false });
      expect(
        yield* adaptFleetHostToWorkerCandidate(fleetHost, {
          ...worker,
          approved: false,
        })
      ).toMatchObject({ approved: false });
    })
);
