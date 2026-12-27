// oxlint-disable max-classes-per-file -- The serving adapter is part of the coordinator contract.
import { Clock, Context, Effect, Exit, Layer, Ref } from "effect";

import { deviceId, WorkerError, WorkerQueue } from "./worker-queue.ts";
import type {
  QueueError,
  Worker,
  WorkerJob,
  WorkerLease,
} from "./worker-queue.ts";
import {
  availableMemoryGb,
  compatibilityWorkerFixtures,
  evaluateWorkerEligibility,
  heartbeatIsFresh,
  heartbeatMaxAgeMs,
  WorkerInventory,
} from "./workers.ts";
import type { DispatchEligibility, EnrolledWorker } from "./workers.ts";

export {
  InMemoryWorkerQueue,
  PostgresWorkerQueue,
  WorkerError,
  WorkerQueue,
} from "./worker-queue.ts";
export type { WorkerJob, WorkerLease } from "./worker-queue.ts";
export const workers: readonly Worker[] = compatibilityWorkerFixtures;

export class ServingController extends Context.Service<
  ServingController,
  {
    readonly pause: (
      physicalDeviceId: string
    ) => Effect.Effect<void, WorkerError>;
    readonly resume: (
      physicalDeviceId: string
    ) => Effect.Effect<void, WorkerError>;
  }
>()("homelab/model-factory/ServingController") {}

interface WorkerDispatch extends DispatchEligibility {
  readonly physicalDeviceId: string;
  readonly workerId: string;
}

interface JobDispatch {
  readonly candidates: readonly WorkerDispatch[];
  readonly jobId: string;
}

interface DispatchResult<A> {
  readonly diagnostics: readonly JobDispatch[];
  readonly result: { readonly lease: WorkerLease; readonly value: A } | null;
}

const rejectedDispatch = (
  diagnostics: readonly JobDispatch[],
  jobId: string,
  candidate: WorkerDispatch
): DispatchResult<never> => ({
  diagnostics: diagnostics.map((job) =>
    job.jobId === jobId
      ? {
          ...job,
          candidates: job.candidates.map((entry) =>
            entry.workerId === candidate.workerId ? candidate : entry
          ),
        }
      : job
  ),
  result: null,
});

interface WorkerCoordinatorShape {
  readonly enqueue: (job: WorkerJob) => Effect.Effect<boolean, QueueError>;
  readonly inspectDispatch: Effect.Effect<readonly JobDispatch[], QueueError>;
  readonly runNext: <A, E, R>(
    run: (lease: WorkerLease) => Effect.Effect<A, E, R>
  ) => Effect.Effect<DispatchResult<A>["result"], E | QueueError, R>;
  readonly runNextWithDiagnostics: <A, E, R>(
    run: (lease: WorkerLease) => Effect.Effect<A, E, R>
  ) => Effect.Effect<DispatchResult<A>, E | QueueError, R>;
}

export class WorkerCoordinator extends Context.Service<
  WorkerCoordinator,
  WorkerCoordinatorShape
>()("homelab/model-factory/WorkerCoordinator") {}

const describeWorker = (
  worker: EnrolledWorker,
  eligibility: DispatchEligibility
): WorkerDispatch => ({
  ...eligibility,
  physicalDeviceId: worker.physicalDeviceId,
  workerId: worker.id,
});

const evaluate = (
  worker: EnrolledWorker,
  job: WorkerJob,
  now: number,
  deviceLeased = false
) =>
  describeWorker(
    worker,
    evaluateWorkerEligibility(worker, job, now, {
      deviceLeased,
      maxHeartbeatAgeMs: heartbeatMaxAgeMs,
    })
  );

const executionWorker = (worker: EnrolledWorker, job: WorkerJob): Worker => ({
  backend: job.backend,
  id: worker.id,
  memoryGb: availableMemoryGb(worker),
  physicalDeviceId: worker.physicalDeviceId,
});

export const WorkerCoordinatorLive = Layer.effect(
  WorkerCoordinator,
  Effect.gen(function* makeCoordinator() {
    const queue = yield* WorkerQueue;
    const serving = yield* ServingController;
    const inventory = yield* WorkerInventory;

    const snapshot = Effect.gen(function* snapshot() {
      const jobs = yield* queue.listQueuedJobs;
      const enrolled = yield* inventory.listWorkers;
      const leases = new Map<string, boolean>();
      for (const { physicalDeviceId } of enrolled) {
        if (!leases.has(physicalDeviceId)) {
          leases.set(
            physicalDeviceId,
            yield* queue.isDeviceLeased(physicalDeviceId)
          );
        }
      }
      const now = yield* Clock.currentTimeMillis;
      return { enrolled, jobs, leases, now };
    });

    const inspectDispatch = snapshot.pipe(
      Effect.map(({ enrolled, jobs, leases, now }) =>
        jobs.map((job) => ({
          candidates: enrolled.map((worker) =>
            evaluate(worker, job, now, leases.get(worker.physicalDeviceId))
          ),
          jobId: job.id,
        }))
      )
    );

    const claim = Effect.gen(function* claim() {
      const { enrolled, jobs, leases, now } = yield* snapshot;
      const diagnostics: JobDispatch[] = [];
      let lease: WorkerLease | null = null;
      for (const job of jobs) {
        const candidates: WorkerDispatch[] = [];
        for (const worker of enrolled) {
          let candidate = evaluate(
            worker,
            job,
            now,
            leases.get(worker.physicalDeviceId)
          );
          if (lease === null && candidate.eligible) {
            lease = yield* queue.claim(executionWorker(worker, job), job.id);
            if (
              lease === null &&
              (yield* queue.isDeviceLeased(worker.physicalDeviceId))
            ) {
              leases.set(worker.physicalDeviceId, true);
              candidate = evaluate(worker, job, now, true);
            }
          }
          candidates.push(candidate);
        }
        diagnostics.push({ candidates, jobId: job.id });
        if (lease !== null) {
          return { diagnostics, lease };
        }
      }
      return { diagnostics, lease: null };
    });

    const requireHealthyLease = Effect.fnUntraced(function* requireHealthyLease(
      lease: WorkerLease
    ) {
      const worker = yield* inventory.getWorker(lease.worker.id);
      const now = yield* Clock.currentTimeMillis;
      if (
        !worker?.online ||
        !heartbeatIsFresh(worker.heartbeatAt, now, heartbeatMaxAgeMs) ||
        !(yield* queue.holdsLease(lease))
      ) {
        return yield* new WorkerError({
          message:
            "Cannot verify the worker and its device lease; stop the job and confirm serving before recovery",
        });
      }
      return worker;
    });

    const runNextWithDiagnostics: WorkerCoordinatorShape["runNextWithDiagnostics"] =
      (run) =>
        Effect.gen(function* dispatchNext() {
          const accepted = yield* Ref.make(false);
          return yield* Effect.acquireUseRelease(
            claim,
            ({ diagnostics, lease }) =>
              Effect.gen(function* runClaim() {
                if (lease === null) {
                  return { diagnostics, result: null };
                }
                const worker = yield* inventory.getWorker(lease.worker.id);
                const now = yield* Clock.currentTimeMillis;
                const candidate: WorkerDispatch =
                  worker?.physicalDeviceId === deviceId(lease.worker)
                    ? evaluate(worker, lease.job, now)
                    : {
                        eligible: false,
                        physicalDeviceId: deviceId(lease.worker),
                        reasons: ["UNAPPROVED"],
                        workerId: lease.worker.id,
                      };
                if (!candidate.eligible) {
                  return rejectedDispatch(diagnostics, lease.job.id, candidate);
                }
                yield* requireHealthyLease(lease);
                yield* Effect.uninterruptibleMask((restore) =>
                  Ref.set(accepted, true).pipe(
                    Effect.andThen(
                      restore(serving.pause(deviceId(lease.worker)))
                    )
                  )
                );
                const ready = yield* requireHealthyLease(lease);
                if (ready.gpuOccupied) {
                  return rejectedDispatch(
                    diagnostics,
                    lease.job.id,
                    describeWorker(ready, {
                      eligible: false,
                      reasons: ["GPU_OCCUPIED"],
                    })
                  );
                }
                const value = yield* run(lease);
                return { diagnostics, result: { lease, value } };
              }),
            ({ lease }, exit) =>
              Effect.gen(function* releaseClaim() {
                if (lease === null) {
                  return;
                }
                if (!(yield* Ref.get(accepted))) {
                  return yield* queue.requeue(lease);
                }
                yield* requireHealthyLease(lease);
                const resumed = yield* Effect.exit(
                  serving.resume(deviceId(lease.worker))
                );
                if (Exit.isFailure(resumed)) {
                  yield* queue.finish(lease, "resume-failed");
                  return yield* Effect.failCause(resumed.cause);
                }
                yield* requireHealthyLease(lease);
                if (Exit.isSuccess(exit)) {
                  return yield* exit.value.result === null
                    ? queue.requeue(lease)
                    : queue.finish(lease, "succeeded");
                }
                yield* queue.finish(
                  lease,
                  Exit.hasInterrupts(exit) ? "interrupted" : "failed"
                );
              })
          );
        });

    return WorkerCoordinator.of({
      enqueue: queue.enqueue,
      inspectDispatch,
      runNext: (run) =>
        Effect.map(runNextWithDiagnostics(run), ({ result }) => result),
      runNextWithDiagnostics,
    });
  })
);
