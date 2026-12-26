// oxlint-disable max-classes-per-file -- The queue, serving adapter and coordinator are related service tags.
import type { PostgresError } from "@homelab/pg/errors";
import { Postgres } from "@homelab/pg/postgres";
import { Context, Effect, Exit, Layer, Ref, Schema } from "effect";
import type { SqlError } from "effect/sql/SqlError";

import { Backend, EpochMs, NonEmpty, Positive, TaskIdSchema } from "./specs.ts";

const WorkerJobSchema = Schema.Struct({
  backend: Backend,
  enqueuedAt: EpochMs,
  id: NonEmpty,
  minMemoryGb: Positive,
  taskId: TaskIdSchema,
});
export type WorkerJob = typeof WorkerJobSchema.Type;

interface Worker {
  readonly id: string;
  readonly backend: typeof Backend.Type;
  readonly memoryGb: number;
}

export const workers: readonly Worker[] = [
  { backend: "mlx", id: "macbook-m3-36gb", memoryGb: 36 },
  { backend: "cuda", id: "homelab-3060ti-8gb", memoryGb: 8 },
];

export interface WorkerLease {
  readonly worker: Worker;
  readonly job: WorkerJob;
}

type Completed = "succeeded" | "failed" | "interrupted" | "resume-failed";
type JobStatus = "queued" | "leased" | Completed;

// oxlint-disable-next-line unicorn/throw-new-error -- TaggedError is a class factory, not a constructor.
export class WorkerError extends Schema.TaggedError<WorkerError>()(
  "WorkerError",
  { message: Schema.String }
) {}

type QueueError = WorkerError | SqlError | PostgresError | Schema.SchemaError;

interface QueueShape {
  readonly enqueue: (job: WorkerJob) => Effect.Effect<boolean, QueueError>;
  readonly claim: (
    worker: Worker
  ) => Effect.Effect<WorkerLease | null, QueueError>;
  readonly finish: (
    lease: WorkerLease,
    status: Completed
  ) => Effect.Effect<void, QueueError>;
}

export class WorkerQueue extends Context.Service<WorkerQueue, QueueShape>()(
  "homelab/model-factory/WorkerQueue"
) {}

export class ServingController extends Context.Service<
  ServingController,
  {
    readonly pause: (workerId: string) => Effect.Effect<void, WorkerError>;
    readonly resume: (workerId: string) => Effect.Effect<void, WorkerError>;
  }
>()("homelab/model-factory/ServingController") {}

const supports = (worker: Worker, job: WorkerJob): boolean =>
  worker.backend === job.backend && worker.memoryGb >= job.minMemoryGb;

interface JobEntry {
  readonly job: WorkerJob;
  readonly status: JobStatus;
  readonly workerId: string | null;
}

const missingLease = (lease: WorkerLease): WorkerError =>
  new WorkerError({
    message: `Lease not held for job ${lease.job.id} on ${lease.worker.id}`,
  });

export const InMemoryWorkerQueue = Layer.effect(
  WorkerQueue,
  Effect.gen(function* InMemoryWorkerQueue() {
    const ref = yield* Ref.make<ReadonlyMap<string, JobEntry>>(new Map());
    return WorkerQueue.of({
      claim: (worker) =>
        Ref.modify(
          ref,
          (jobs): [WorkerLease | null, ReadonlyMap<string, JobEntry>] => {
            if (
              [...jobs.values()].some(
                ({ status, workerId }) =>
                  workerId === worker.id &&
                  (status === "leased" || status === "resume-failed")
              )
            ) {
              return [null, jobs];
            }
            const [entry] = [...jobs.values()]
              .filter(
                ({ status, job }) =>
                  status === "queued" && supports(worker, job)
              )
              .toSorted(
                (a, b) =>
                  a.job.enqueuedAt - b.job.enqueuedAt ||
                  a.job.id.localeCompare(b.job.id)
              );
            if (entry === undefined) {
              return [null, jobs];
            }
            const { job } = entry;
            return [
              { job, worker },
              new Map(jobs).set(job.id, {
                job,
                status: "leased",
                workerId: worker.id,
              }),
            ];
          }
        ),
      enqueue: Effect.fnUntraced(function* enqueue(input) {
        const job = yield* Schema.decodeUnknownEffect(WorkerJobSchema)(input);
        return yield* Ref.modify(ref, (jobs) =>
          jobs.has(job.id)
            ? [false, jobs]
            : [
                true,
                new Map(jobs).set(job.id, {
                  job,
                  status: "queued",
                  workerId: null,
                }),
              ]
        );
      }),
      finish: Effect.fnUntraced(function* finish(lease, status) {
        const finished = yield* Ref.modify(ref, (jobs) => {
          const entry = jobs.get(lease.job.id);
          return entry?.status === "leased" &&
            entry.workerId === lease.worker.id
            ? [true, new Map(jobs).set(lease.job.id, { ...entry, status })]
            : [false, jobs];
        });
        if (!finished) {
          return yield* missingLease(lease);
        }
      }),
    });
  })
);

const decodeJobs = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ data: Schema.fromJsonString(WorkerJobSchema) }))
);

export const PostgresWorkerQueue = Layer.effect(
  WorkerQueue,
  Effect.gen(function* PostgresWorkerQueue() {
    const { sql, transaction } = yield* Postgres;
    return WorkerQueue.of({
      claim: (worker) =>
        transaction(
          Effect.gen(function* claimWorker() {
            // Serialize claims for the same physical worker across coordinators.
            const [lock] = yield* sql<{ readonly acquired: boolean }>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${`model-factory:${worker.id}`}, 0)) AS acquired`;
            if (lock?.acquired !== true) {
              return null;
            }
            const rows = yield* sql`UPDATE model_worker_jobs
        SET status = 'leased', worker_id = ${worker.id}
        WHERE id = (
          SELECT j.id FROM model_worker_jobs j
          WHERE j.status = 'queued' AND j.backend = ${worker.backend} AND j.min_memory_gb <= ${worker.memoryGb}
            AND NOT EXISTS (SELECT 1 FROM model_worker_jobs
              WHERE worker_id = ${worker.id} AND status IN ('leased', 'resume-failed'))
          ORDER BY j.enqueued_at, j.id LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        RETURNING jsonb_build_object('id', id, 'taskId', task_id, 'backend', backend,
          'minMemoryGb', min_memory_gb, 'enqueuedAt', enqueued_at)::text AS data`;
            const [row] = yield* decodeJobs(rows);
            return row === undefined ? null : { job: row.data, worker };
          })
        ),
      enqueue: Effect.fnUntraced(function* enqueue(input) {
        const job = yield* Schema.decodeUnknownEffect(WorkerJobSchema)(input);
        const inserted =
          yield* sql`INSERT INTO model_worker_jobs (id, task_id, backend, min_memory_gb, enqueued_at)
        VALUES (${job.id}, ${job.taskId}, ${job.backend}, ${job.minMemoryGb}, ${job.enqueuedAt})
        ON CONFLICT (id) DO NOTHING RETURNING id`;
        return inserted.length === 1;
      }),
      finish: Effect.fnUntraced(function* finish(lease, status) {
        const completed =
          yield* sql`UPDATE model_worker_jobs SET status = ${status}
        WHERE id = ${lease.job.id} AND status = 'leased' AND worker_id = ${lease.worker.id} RETURNING id`;
        if (completed.length !== 1) {
          return yield* missingLease(lease);
        }
      }),
    });
  })
);

interface WorkerCoordinatorShape {
  readonly enqueue: (job: WorkerJob) => Effect.Effect<boolean, QueueError>;
  readonly runNext: <A, E, R>(
    run: (lease: WorkerLease) => Effect.Effect<A, E, R>
  ) => Effect.Effect<
    { readonly lease: WorkerLease; readonly value: A } | null,
    E | QueueError,
    R
  >;
}

const completionStatus = (
  job: Exit.Exit<unknown, unknown>,
  resume: Exit.Exit<void, WorkerError>
): Completed => {
  if (Exit.isFailure(resume)) {
    return "resume-failed";
  }
  if (Exit.isSuccess(job)) {
    return "succeeded";
  }
  return Exit.hasInterrupts(job) ? "interrupted" : "failed";
};

export class WorkerCoordinator extends Context.Service<
  WorkerCoordinator,
  WorkerCoordinatorShape
>()("homelab/model-factory/WorkerCoordinator") {}

export const WorkerCoordinatorLive = Layer.effect(
  WorkerCoordinator,
  Effect.gen(function* WorkerCoordinatorLive() {
    const queue = yield* WorkerQueue;
    const serving = yield* ServingController;
    const claim = Effect.gen(function* claim() {
      for (const worker of workers) {
        const lease = yield* queue.claim(worker);
        if (lease !== null) {
          return lease;
        }
      }
      return null;
    });

    return WorkerCoordinator.of({
      enqueue: (job) =>
        workers.some((worker) => supports(worker, job))
          ? queue.enqueue(job)
          : Effect.fail(
              new WorkerError({ message: "No worker meets job requirements" })
            ),
      runNext: (run) =>
        Effect.acquireUseRelease(
          claim,
          (lease) =>
            lease === null
              ? Effect.succeed(null)
              : serving.pause(lease.worker.id).pipe(
                  Effect.flatMap(() => run(lease)),
                  Effect.map((value) => ({ lease, value }))
                ),
          (lease, exit) =>
            lease === null
              ? Effect.void
              : Effect.gen(function* runNext() {
                  const resume = yield* Effect.exit(
                    serving.resume(lease.worker.id)
                  );
                  yield* queue.finish(lease, completionStatus(exit, resume));
                  if (Exit.isFailure(resume)) {
                    return yield* Effect.failCause(resume.cause);
                  }
                })
        ),
    });
  })
);
