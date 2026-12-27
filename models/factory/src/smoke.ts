import { Clock, Effect, Layer } from "effect";

import {
  InMemoryWorkerQueue,
  ServingController,
  WorkerCoordinator,
  WorkerCoordinatorLive,
  WorkerError,
  WorkerQueue,
} from "./coordinator.ts";
import { InMemoryWorkerInventory, WorkerInventory } from "./workers.ts";
import type { EnrolledWorker } from "./workers.ts";

const workerFixture = (heartbeatAt: number): EnrolledWorker => ({
  acceleratorKind: "local-mlx",
  activeJobs: 0,
  approved: true,
  freeMemoryGb: 2,
  gpuOccupied: false,
  heartbeatAt,
  hostId: "smoke-host",
  hostKind: "standalone",
  id: "smoke-worker",
  maxConcurrency: 1,
  memoryType: "unified-memory",
  online: true,
  permittedDataClasses: ["synthetic"],
  permittedTasks: ["smoke-synthetic"],
  physicalDeviceId: "smoke-device",
  provider: "local",
  reservedMemoryGb: 1,
  runtime: "mlx",
  servingHandoff: "none",
  state: "active",
  totalMemoryGb: 2,
});

const fixtureServices = Layer.mergeAll(
  InMemoryWorkerQueue,
  InMemoryWorkerInventory,
  Layer.succeed(ServingController, {
    pause: () => Effect.void,
    resume: () => Effect.void,
  })
);

const boundedAggregate = Effect.gen(function* boundedAggregate() {
  const start = yield* Clock.currentTimeMillis;
  const sampleCount = 256;
  let checksum = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    checksum += ((i * 17 + 41) % 31) * ((i * 13 + 7) % 29);
  }
  const end = yield* Clock.currentTimeMillis;
  return { checksum, elapsedMs: Math.max(0, end - start), sampleCount };
});

export const runWorkerSmoke = (optIn: boolean) =>
  Effect.gen(function* workerSmoke() {
    if (!optIn) {
      return yield* new WorkerError({
        message: "Worker smoke requires --opt-in",
      });
    }
    const inventory = yield* WorkerInventory;
    const coordinator = yield* WorkerCoordinator;
    const queue = yield* WorkerQueue;
    const now = yield* Clock.currentTimeMillis;
    const worker = workerFixture(now);
    yield* inventory.upsertWorker({
      ...worker,
      approved: false,
      id: "smoke-unapproved",
      physicalDeviceId: "smoke-unapproved-device",
    });
    yield* inventory.upsertWorker(worker);
    yield* coordinator.enqueue({
      backend: "mlx",
      enqueuedAt: now,
      id: "local-worker-smoke",
      minMemoryGb: 1,
      taskId: "smoke-synthetic",
    });
    const { diagnostics, result } = yield* coordinator.runNextWithDiagnostics(
      ({ job }) =>
        job.taskId === "smoke-synthetic" &&
        (job.dataClass ?? "synthetic") === "synthetic"
          ? boundedAggregate
          : Effect.fail(
              new WorkerError({
                message:
                  "This runner only accepts the built-in synthetic smoke task",
              })
            )
    );
    if (result === null) {
      return yield* new WorkerError({
        message: "Smoke fixture was not dispatched",
      });
    }
    const { id: workerId, physicalDeviceId } = result.lease.worker;
    if (
      physicalDeviceId === undefined ||
      (yield* queue.isDeviceLeased(physicalDeviceId))
    ) {
      return yield* new WorkerError({
        message: "Smoke fixture did not release its device lease",
      });
    }
    return {
      acceleratorCheck: {
        reason:
          "CPU-only synthetic fixture; no accelerator was probed or used.",
        status: "skipped",
      },
      aggregate: result.value,
      diagnostics,
      leaseReleased: true,
      physicalDeviceId,
      workerId,
    } as const;
  }).pipe(
    Effect.provide(
      WorkerCoordinatorLive.pipe(Layer.provideMerge(fixtureServices))
    )
  );
