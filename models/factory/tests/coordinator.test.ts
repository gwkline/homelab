import { it } from "@effect/vitest";
import { fakeLayer, fakePostgres } from "@homelab/pg/fake";
import { Clock, Deferred, Effect, Fiber, Layer, Ref } from "effect";
import { expect } from "vitest";

import {
  InMemoryWorkerQueue,
  PostgresWorkerQueue,
  ServingController,
  WorkerCoordinator,
  WorkerCoordinatorLive,
  WorkerError,
  WorkerQueue,
  workers,
} from "../src/coordinator.ts";
import type { WorkerJob } from "../src/coordinator.ts";
import { InMemoryWorkerInventory, WorkerInventory } from "../src/workers.ts";
import type { EnrolledWorker } from "../src/workers.ts";

const mlx: WorkerJob = {
  id: "mlx",
  taskId: "gavin-voice",
  backend: "mlx",
  minMemoryGb: 36,
  enqueuedAt: 1,
};
const cuda: WorkerJob = {
  id: "cuda",
  taskId: "email-classifier",
  backend: "cuda",
  minMemoryGb: 8,
  enqueuedAt: 2,
};

const coordinatorLayer = (
  serving: ServingController["Service"],
  queue = InMemoryWorkerQueue
) =>
  WorkerCoordinatorLive.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        queue,
        InMemoryWorkerInventory,
        Layer.succeed(ServingController, serving)
      )
    )
  );

const enroll = (overrides: Partial<EnrolledWorker> = {}) =>
  Effect.gen(function* enrollFixture() {
    const inventory = yield* WorkerInventory;
    return yield* inventory.upsertWorker({
      acceleratorKind: "local-mlx",
      activeJobs: 0,
      approved: true,
      freeMemoryGb: 36,
      gpuOccupied: false,
      heartbeatAt: yield* Clock.currentTimeMillis,
      hostId: "fixture-host",
      hostKind: "standalone",
      id: "macbook-m3-36gb",
      maxConcurrency: 1,
      memoryType: "unified-memory",
      online: true,
      permittedTasks: ["gavin-voice"],
      physicalDeviceId: "macbook-m3-36gb",
      provider: "local",
      reservedMemoryGb: 0,
      runtime: "mlx",
      servingHandoff: "available",
      state: "active",
      totalMemoryGb: 36,
      ...overrides,
    });
  });

const recovery = {
  confirmedJobStopped: true,
  confirmedServingHealthy: true,
  reason: "Fixture job stopped and serving recovered",
} as const;

const pauseResumeLog = (events: string[]) => ({
  pause: (id: string) =>
    Effect.sync(() => {
      events.push(`pause:${id}`);
    }),
  resume: (id: string) =>
    Effect.sync(() => {
      events.push(`resume:${id}`);
    }),
});

it.effect(
  "selects appropriate workers, pauses before running and resumes after both success and failure",
  () => {
    const events: string[] = [];
    return Effect.gen(function* testMatching() {
      const coordinator = yield* WorkerCoordinator;
      const unsupported = yield* Effect.result(
        coordinator.enqueue({ ...cuda, id: "too-large", minMemoryGb: 9 })
      );
      expect(unsupported._tag).toBe("Success");
      expect(yield* coordinator.runNext(() => Effect.void)).toBeNull();
      yield* enroll();
      yield* enroll({
        acceleratorKind: "local-cuda",
        freeMemoryGb: 8,
        id: "homelab-3060ti-8gb",
        memoryType: "dedicated-vram",
        permittedTasks: ["email-classifier"],
        physicalDeviceId: "homelab-3060ti-8gb",
        runtime: "cuda",
        totalMemoryGb: 8,
      });
      expect(yield* coordinator.enqueue(mlx)).toBe(true);
      expect(yield* coordinator.enqueue(mlx)).toBe(false);
      expect(yield* coordinator.enqueue(cuda)).toBe(true);
      const successful = yield* coordinator.runNext(({ worker }) =>
        Effect.sync(() => {
          events.push(`run:${worker.id}`);
          return "done";
        })
      );
      expect(successful).toMatchObject({
        lease: { job: mlx, worker: { id: "macbook-m3-36gb" } },
        value: "done",
      });
      const failed = yield* Effect.result(
        coordinator.runNext(({ worker }) =>
          Effect.sync(() => {
            events.push(`run:${worker.id}`);
          }).pipe(Effect.andThen(Effect.fail("runner failed")))
        )
      );
      expect(failed).toMatchObject({
        _tag: "Failure",
        failure: "runner failed",
      });
      expect(events).toEqual([
        "pause:macbook-m3-36gb",
        "run:macbook-m3-36gb",
        "resume:macbook-m3-36gb",
        "pause:homelab-3060ti-8gb",
        "run:homelab-3060ti-8gb",
        "resume:homelab-3060ti-8gb",
      ]);
      expect(yield* coordinator.runNext(() => Effect.void)).toBeNull();
    }).pipe(Effect.provide(coordinatorLayer(pauseResumeLog(events))));
  }
);

it.effect(
  "does not double lease a worker and resumes before reuse on interruption",
  () => {
    const events: string[] = [];
    return Effect.gen(function* testInterruption() {
      const coordinator = yield* WorkerCoordinator;
      const started = yield* Deferred.make<boolean>();
      yield* enroll();
      yield* coordinator.enqueue(mlx);
      yield* coordinator.enqueue({ ...mlx, id: "second" });
      const running = yield* coordinator
        .runNext(() =>
          Deferred.succeed(started, true).pipe(Effect.andThen(Effect.never))
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);
      expect(yield* coordinator.runNext(() => Effect.void)).toBeNull();
      yield* Fiber.interrupt(running);
      expect(events).toEqual([
        "pause:macbook-m3-36gb",
        "resume:macbook-m3-36gb",
      ]);
      expect(yield* coordinator.runNext(() => Effect.void)).toMatchObject({
        lease: { job: { id: "second" } },
      });
    }).pipe(Effect.provide(coordinatorLayer(pauseResumeLog(events))));
  }
);

it.effect(
  "attempts to resume after a failed pause and quarantines a worker when resume itself fails",
  () => {
    const events: string[] = [];
    return Effect.gen(function* testPauseResumeErrors() {
      const coordinator = yield* WorkerCoordinator;
      const queue = yield* WorkerQueue;
      const worker = yield* enroll();
      yield* coordinator.enqueue(mlx);
      yield* coordinator.enqueue({ ...mlx, id: "second" });
      const exit = yield* Effect.exit(
        coordinator.runNext(() =>
          Effect.sync(() => {
            events.push("unexpected run");
          })
        )
      );
      expect(exit._tag).toBe("Failure");
      expect(events).toEqual(["pause failed", "resume failed"]);
      expect(yield* coordinator.runNext(() => Effect.void)).toBeNull();
      expect(yield* queue.isDeviceLeased(worker.physicalDeviceId)).toBe(true);
      expect(
        (yield* Effect.result(
          queue.recoverDeviceLease(worker.physicalDeviceId, {
            ...recovery,
            reason: " ",
          })
        ))._tag
      ).toBe("Failure");
      expect(
        yield* queue.recoverDeviceLease(worker.physicalDeviceId, recovery)
      ).toBe(true);
      expect(yield* queue.isDeviceLeased(worker.physicalDeviceId)).toBe(false);
    }).pipe(
      Effect.provide(
        coordinatorLayer({
          pause: () =>
            Effect.sync(() => {
              events.push("pause failed");
            }).pipe(
              Effect.andThen(
                Effect.fail(new WorkerError({ message: "pause failed" }))
              )
            ),
          resume: () =>
            Effect.sync(() => {
              events.push("resume failed");
            }).pipe(
              Effect.andThen(
                Effect.fail(new WorkerError({ message: "resume failed" }))
              )
            ),
        })
      )
    );
  }
);

it.effect(
  "keeps unapproved and drained workers out until explicitly enabled",
  () =>
    Effect.gen(function* testEnrollment() {
      const coordinator = yield* WorkerCoordinator;
      const inventory = yield* WorkerInventory;
      yield* coordinator.enqueue(mlx);
      expect(yield* coordinator.inspectDispatch).toEqual([
        { candidates: [], jobId: mlx.id },
      ]);
      const worker = yield* enroll({ approved: false });
      expect(yield* coordinator.inspectDispatch).toMatchObject([
        { candidates: [{ reasons: ["UNAPPROVED"] }] },
      ]);
      yield* inventory.upsertWorker({ ...worker, approved: true });
      yield* inventory.setWorkerState(worker.id, "draining");
      expect(
        yield* coordinator.runNextWithDiagnostics(() =>
          Effect.die("unexpected dispatch")
        )
      ).toMatchObject({
        diagnostics: [{ candidates: [{ reasons: ["DRAINING"] }] }],
        result: null,
      });
      yield* inventory.setWorkerState(worker.id, "active");
      expect(
        yield* coordinator.runNext(() => Effect.succeed("done"))
      ).toMatchObject({ value: "done" });
    }).pipe(Effect.provide(coordinatorLayer(pauseResumeLog([]))))
);

it.effect(
  "rechecks enrollment after claim without touching serving if it changed",
  () => {
    const baseQueue = InMemoryWorkerQueue;
    const racingQueue = Layer.effect(
      WorkerQueue,
      Effect.gen(function* racing() {
        const inventory = yield* WorkerInventory;
        const queue = yield* WorkerQueue;
        const firstClaim = yield* Ref.make(true);
        return WorkerQueue.of({
          ...queue,
          claim: (worker, id) =>
            queue.claim(worker, id).pipe(
              Effect.tap((lease) =>
                Effect.gen(function* drainOnFirstClaim() {
                  if (
                    lease !== null &&
                    (yield* Ref.getAndSet(firstClaim, false))
                  ) {
                    yield* inventory
                      .setWorkerState(worker.id, "draining")
                      .pipe(Effect.orDie);
                  }
                })
              )
            ),
        });
      })
    ).pipe(Layer.provide(Layer.merge(InMemoryWorkerInventory, baseQueue)));
    const events: string[] = [];
    return Effect.gen(function* testRevalidation() {
      const coordinator = yield* WorkerCoordinator;
      const queue = yield* WorkerQueue;
      const inventory = yield* WorkerInventory;
      const worker = yield* enroll();
      yield* coordinator.enqueue(mlx);
      expect(
        yield* coordinator.runNextWithDiagnostics(() =>
          Effect.die("unexpected dispatch")
        )
      ).toMatchObject({
        diagnostics: [{ candidates: [{ reasons: ["DRAINING"] }] }],
        result: null,
      });
      expect(yield* queue.isDeviceLeased(worker.physicalDeviceId)).toBe(false);
      expect(events).toEqual([]);
      expect(yield* queue.listQueuedJobs).toEqual([mlx]);
      yield* inventory.setWorkerState(worker.id, "active");
      expect(
        yield* coordinator.runNext(() => Effect.succeed("done"))
      ).toMatchObject({
        lease: { job: mlx },
        value: "done",
      });
    }).pipe(
      Effect.provide(coordinatorLayer(pauseResumeLog(events), racingQueue))
    );
  }
);

it.effect(
  "does not start a job when the GPU becomes occupied during serving pause",
  () => {
    const events: string[] = [];
    const serving = Layer.effect(
      ServingController,
      Effect.gen(function* occupiedDuringPause() {
        const inventory = yield* WorkerInventory;
        return ServingController.of({
          ...pauseResumeLog(events),
          pause: (id) =>
            pauseResumeLog(events)
              .pause(id)
              .pipe(
                Effect.andThen(inventory.setGpuOccupied(id, true)),
                Effect.orDie,
                Effect.asVoid
              ),
        });
      })
    ).pipe(Layer.provide(InMemoryWorkerInventory));
    return Effect.gen(function* testOccupiedGpu() {
      const coordinator = yield* WorkerCoordinator;
      const queue = yield* WorkerQueue;
      const worker = yield* enroll();
      yield* coordinator.enqueue(mlx);
      expect(
        yield* coordinator.runNextWithDiagnostics(() =>
          Effect.die("unexpected dispatch")
        )
      ).toMatchObject({
        diagnostics: [{ candidates: [{ reasons: ["GPU_OCCUPIED"] }] }],
        result: null,
      });
      expect(events).toEqual([
        `pause:${worker.physicalDeviceId}`,
        `resume:${worker.physicalDeviceId}`,
      ]);
      expect(yield* queue.isDeviceLeased(worker.physicalDeviceId)).toBe(false);
      expect(yield* queue.listQueuedJobs).toEqual([mlx]);
    }).pipe(
      Effect.provide(
        WorkerCoordinatorLive.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              InMemoryWorkerQueue,
              InMemoryWorkerInventory,
              serving
            )
          )
        )
      )
    );
  }
);

it.effect(
  "does not release an offline worker's lease or accept a late finish after recovery",
  () => {
    const events: string[] = [];
    return Effect.gen(function* testLostWorker() {
      const coordinator = yield* WorkerCoordinator;
      const inventory = yield* WorkerInventory;
      const queue = yield* WorkerQueue;
      const worker = yield* enroll({ physicalDeviceId: "fixture-device" });
      yield* enroll({
        id: "other-alias",
        physicalDeviceId: worker.physicalDeviceId,
      });
      yield* coordinator.enqueue(mlx);
      yield* coordinator.enqueue({ ...mlx, id: "second" });
      const started = yield* Deferred.make<string>();
      const resultMayReturn = yield* Deferred.make<boolean>();
      const running = yield* coordinator
        .runNext(({ worker: selected }) =>
          Deferred.succeed(started, selected.id).pipe(
            Effect.andThen(Deferred.await(resultMayReturn)),
            Effect.as("late result")
          )
        )
        .pipe(Effect.result, Effect.forkChild);
      expect(yield* Deferred.await(started)).toBe(worker.id);
      yield* inventory.recordHeartbeat(worker.id, { ...worker, online: false });
      expect(yield* coordinator.inspectDispatch).toMatchObject([
        {
          candidates: [
            { reasons: ["OFFLINE", "DEVICE_LEASED"] },
            { reasons: ["DEVICE_LEASED"] },
          ],
        },
      ]);
      expect(
        yield* coordinator.runNext(() => Effect.die("double dispatch"))
      ).toBeNull();
      yield* Deferred.succeed(resultMayReturn, true);
      expect(yield* Fiber.join(running)).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "WorkerError" },
      });
      expect(yield* queue.isDeviceLeased(worker.physicalDeviceId)).toBe(true);
      expect(events).toEqual(["pause:fixture-device"]);
      expect(
        yield* queue.recoverDeviceLease(worker.physicalDeviceId, recovery)
      ).toBe(true);
      const legacyLease = {
        generation: "1",
        job: mlx,
        worker: {
          backend: "mlx",
          id: worker.id,
          memoryGb: 36,
          physicalDeviceId: worker.physicalDeviceId,
        },
      } as const;
      expect(
        yield* Effect.result(queue.finish(legacyLease, "succeeded"))
      ).toMatchObject({ _tag: "Failure", failure: { _tag: "WorkerError" } });
      expect(
        yield* coordinator.runNext(() => Effect.succeed("recovered"))
      ).toMatchObject({
        lease: { worker: { id: "other-alias" } },
        value: "recovered",
      });
    }).pipe(Effect.provide(coordinatorLayer(pauseResumeLog(events))));
  }
);

it.effect(
  "allows only one concurrent physical-device claim across two aliases",
  () =>
    Effect.gen(function* testConcurrentAliases() {
      const queue = yield* WorkerQueue;
      const [worker] = workers;
      if (!worker) {
        return yield* Effect.die("Missing fixture");
      }
      yield* queue.enqueue(mlx);
      yield* queue.enqueue({ ...mlx, id: "other" });
      const first = { ...worker, physicalDeviceId: "fixture-device" };
      const second = { ...first, id: "other-alias" };
      const claims = yield* Effect.all(
        [queue.claim(first), queue.claim(second)],
        { concurrency: 2 }
      );
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(yield* queue.listQueuedJobs).toHaveLength(1);
      const lease = claims.find((claim) => claim !== null);
      if (!lease) {
        return yield* Effect.die("No claim");
      }
      yield* queue.requeue(lease);
      expect(yield* queue.claim(first, mlx.id)).toMatchObject({
        generation: "2",
      });
      expect(yield* queue.holdsLease(lease)).toBe(false);
      expect((yield* Effect.result(queue.requeue(lease)))._tag).toBe("Failure");
      expect(
        (yield* Effect.result(queue.finish(lease, "succeeded")))._tag
      ).toBe("Failure");
    }).pipe(Effect.provide(InMemoryWorkerQueue))
);

it.effect(
  "claims durable jobs under a Postgres transaction and finalizes their lease",
  () => {
    const fake = fakePostgres(({ text: query }) => {
      if (query.includes("advisory_xact_lock")) {
        return {
          _tag: "rows",
          columns: [{ name: "acquired", typeOid: 16 }],
          rows: [["t"]],
        };
      }
      if (query.includes("SKIP LOCKED")) {
        return {
          _tag: "rows",
          columns: [{ name: "data" }, { name: "generation" }],
          rows: [[JSON.stringify(mlx), "1"]],
        };
      }
      const write = /INSERT|UPDATE/u.test(query);
      return {
        _tag: "rows",
        columns: write ? [{ name: "id" }] : [],
        rows: write ? [[mlx.id]] : [],
      };
    });
    return Effect.gen(function* testPostgresQueue() {
      const queue = yield* WorkerQueue;
      expect(yield* queue.enqueue(mlx)).toBe(true);
      const worker = workers.find(({ backend }) => backend === "mlx");
      expect(worker).toBeDefined();
      if (worker === undefined) {
        return;
      }
      const alias = { ...worker, physicalDeviceId: "fixture-device" };
      const lease = yield* queue.claim(alias);
      expect(lease).toEqual({ generation: "1", worker: alias, job: mlx });
      if (lease === null) {
        return;
      }
      yield* queue.finish(lease, "succeeded");
      const statements = fake.queries();
      expect(
        statements.map(
          ({ text }) => /^\s*(?<command>\w+)/u.exec(text)?.groups?.command
        )
      ).toEqual(["INSERT", "BEGIN", "SELECT", "UPDATE", "COMMIT", "UPDATE"]);
      expect(statements[2]?.parameters).toEqual([
        "model-factory:fixture-device",
      ]);
      expect(statements[3]?.parameters).toEqual([
        alias.physicalDeviceId,
        worker.backend,
        Buffer.from([0, 0, 0, worker.memoryGb]).toString("utf-8"),
        alias.physicalDeviceId,
      ]);
      expect(statements[5]?.parameters).toEqual([
        "succeeded",
        mlx.id,
        alias.physicalDeviceId,
        "1",
      ]);
    }).pipe(
      Effect.provide(PostgresWorkerQueue.pipe(Layer.provide(fakeLayer(fake))))
    );
  }
);
