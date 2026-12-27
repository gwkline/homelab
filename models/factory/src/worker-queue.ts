// oxlint-disable max-classes-per-file -- The service shares its typed lease error with callers.
import type { PostgresError } from "@homelab/pg/errors";
import { Postgres } from "@homelab/pg/postgres";
import { Context, Effect, Layer, Ref, Schema } from "effect";
import type { SqlError } from "effect/sql/SqlError";

import { Backend, EpochMs, NonEmpty, Positive } from "./specs.ts";
import { DataClass, DispatchTaskId } from "./workers.ts";

const WorkerJobSchema = Schema.Struct({
  backend: Backend,
  dataClass: Schema.optionalKey(DataClass),
  enqueuedAt: EpochMs,
  id: NonEmpty,
  minMemoryGb: Positive,
  taskId: DispatchTaskId,
});
export type WorkerJob = typeof WorkerJobSchema.Type;

export const decodeWorkerJob = Schema.decodeUnknownEffect(WorkerJobSchema);

export interface Worker {
  readonly id: string;
  readonly backend: typeof Backend.Type;
  readonly memoryGb: number;
  readonly physicalDeviceId?: string;
}

export const deviceId = (worker: Worker): string =>
  worker.physicalDeviceId ?? worker.id;

export interface WorkerLease {
  readonly generation: string;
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

export type QueueError =
  | WorkerError
  | SqlError
  | PostgresError
  | Schema.SchemaError;

interface RecoveryConfirmation {
  readonly confirmedJobStopped: true;
  readonly confirmedServingHealthy: true;
  readonly reason: string;
}

const validateRecovery = (confirmation: RecoveryConfirmation) =>
  confirmation?.confirmedJobStopped === true &&
  confirmation.confirmedServingHealthy === true &&
  typeof confirmation.reason === "string" &&
  confirmation.reason.trim().length > 0
    ? Effect.void
    : Effect.fail(
        new WorkerError({
          message:
            "Lease recovery requires confirmation that the job stopped and serving is healthy, with a reason",
        })
      );

interface QueueShape {
  readonly enqueue: (job: WorkerJob) => Effect.Effect<boolean, QueueError>;
  readonly claim: (
    worker: Worker,
    jobId?: string
  ) => Effect.Effect<WorkerLease | null, QueueError>;
  readonly finish: (
    lease: WorkerLease,
    status: Completed
  ) => Effect.Effect<void, QueueError>;
  readonly holdsLease: (
    lease: WorkerLease
  ) => Effect.Effect<boolean, QueueError>;
  readonly isDeviceLeased: (
    physicalDeviceId: string
  ) => Effect.Effect<boolean, QueueError>;
  readonly listQueuedJobs: Effect.Effect<readonly WorkerJob[], QueueError>;
  readonly requeue: (lease: WorkerLease) => Effect.Effect<void, QueueError>;
  readonly recoverDeviceLease: (
    physicalDeviceId: string,
    confirmation: RecoveryConfirmation
  ) => Effect.Effect<boolean, QueueError>;
}

export class WorkerQueue extends Context.Service<WorkerQueue, QueueShape>()(
  "homelab/model-factory/WorkerQueue"
) {}

const supports = (worker: Worker, job: WorkerJob): boolean =>
  worker.backend === job.backend && worker.memoryGb >= job.minMemoryGb;

interface JobEntry {
  readonly generation: bigint;
  readonly job: WorkerJob;
  readonly status: JobStatus;
  readonly workerId: string | null;
}

const holdsDevice = (entry: JobEntry, id: string) =>
  entry.workerId === id &&
  (entry.status === "leased" || entry.status === "resume-failed");
const matchesLease = (
  entry: JobEntry | undefined,
  lease: WorkerLease
): entry is JobEntry =>
  entry?.status === "leased" &&
  entry.workerId === deviceId(lease.worker) &&
  entry.generation.toString() === lease.generation;
const queuedJobs = (jobs: ReadonlyMap<string, JobEntry>) =>
  [...jobs.values()]
    .filter(({ status }) => status === "queued")
    .map(({ job }) => job)
    .toSorted(
      (a, b) => a.enqueuedAt - b.enqueuedAt || a.id.localeCompare(b.id)
    );

const missingLease = (lease: WorkerLease): WorkerError =>
  new WorkerError({
    message: `Lease not held for job ${lease.job.id} on ${lease.worker.id}`,
  });

export const InMemoryWorkerQueue = Layer.effect(
  WorkerQueue,
  Effect.gen(function* InMemoryWorkerQueue() {
    const ref = yield* Ref.make<ReadonlyMap<string, JobEntry>>(new Map());
    return WorkerQueue.of({
      claim: (worker, jobId) =>
        Ref.modify(
          ref,
          (jobs): [WorkerLease | null, ReadonlyMap<string, JobEntry>] => {
            const id = deviceId(worker);
            if ([...jobs.values()].some((entry) => holdsDevice(entry, id))) {
              return [null, jobs];
            }
            const job = queuedJobs(jobs).find(
              (candidate) =>
                (jobId === undefined || candidate.id === jobId) &&
                supports(worker, candidate)
            );
            const entry = job === undefined ? undefined : jobs.get(job.id);
            if (entry === undefined) {
              return [null, jobs];
            }
            const generation = entry.generation + 1n;
            return [
              { generation: generation.toString(), job: entry.job, worker },
              new Map(jobs).set(entry.job.id, {
                generation,
                job: entry.job,
                status: "leased",
                workerId: id,
              }),
            ];
          }
        ),
      enqueue: Effect.fnUntraced(function* enqueue(input) {
        const job = yield* decodeWorkerJob(input);
        return yield* Ref.modify(ref, (jobs) =>
          jobs.has(job.id)
            ? [false, jobs]
            : [
                true,
                new Map(jobs).set(job.id, {
                  generation: 0n,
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
          return matchesLease(entry, lease)
            ? [true, new Map(jobs).set(lease.job.id, { ...entry, status })]
            : [false, jobs];
        });
        if (!finished) {
          return yield* missingLease(lease);
        }
      }),
      holdsLease: (lease) =>
        Effect.map(Ref.get(ref), (jobs) =>
          matchesLease(jobs.get(lease.job.id), lease)
        ),
      isDeviceLeased: (id) =>
        Effect.map(Ref.get(ref), (jobs) =>
          [...jobs.values()].some((entry) => holdsDevice(entry, id))
        ),
      listQueuedJobs: Effect.map(Ref.get(ref), queuedJobs),
      recoverDeviceLease: Effect.fnUntraced(
        function* recoverDeviceLease(id, confirmation) {
          yield* validateRecovery(confirmation);
          return yield* Ref.modify(ref, (jobs) => {
            const entry = [...jobs.values()].find((job) =>
              holdsDevice(job, id)
            );
            return entry === undefined
              ? [false, jobs]
              : [
                  true,
                  new Map(jobs).set(entry.job.id, {
                    ...entry,
                    status: "interrupted",
                  }),
                ];
          });
        }
      ),
      requeue: Effect.fnUntraced(function* requeue(lease) {
        const released = yield* Ref.modify(ref, (jobs) => {
          const entry = jobs.get(lease.job.id);
          return matchesLease(entry, lease)
            ? [
                true,
                new Map(jobs).set(lease.job.id, {
                  ...entry,
                  status: "queued",
                  workerId: null,
                }),
              ]
            : [false, jobs];
        });
        if (!released) {
          return yield* missingLease(lease);
        }
      }),
    });
  })
);

const decodeJobs = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ data: Schema.fromJsonString(WorkerJobSchema) }))
);
const decodeClaims = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      data: Schema.fromJsonString(WorkerJobSchema),
      generation: Schema.String,
    })
  )
);

export const PostgresWorkerQueue = Layer.effect(
  WorkerQueue,
  Effect.gen(function* PostgresWorkerQueue() {
    const { sql, transaction } = yield* Postgres;
    return WorkerQueue.of({
      claim: (worker, jobId) =>
        transaction(
          Effect.gen(function* claimWorker() {
            const id = deviceId(worker);
            const [lock] = yield* sql<{ readonly acquired: boolean }>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${`model-factory:${id}`}, 0)) AS acquired`;
            if (lock?.acquired !== true) {
              return null;
            }
            const rows = yield* sql`UPDATE model_worker_jobs
        SET status = 'leased', worker_id = ${id}, lease_generation = lease_generation + 1
        WHERE id = (
          SELECT j.id FROM model_worker_jobs j
          WHERE j.status = 'queued' AND j.backend = ${worker.backend} AND j.min_memory_gb <= ${worker.memoryGb}
            AND NOT EXISTS (SELECT 1 FROM model_worker_jobs
              WHERE worker_id = ${id} AND status IN ('leased', 'resume-failed'))
            ${jobId === undefined ? sql.literal("") : sql`AND j.id = ${jobId}`}
          ORDER BY j.enqueued_at, j.id LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        RETURNING jsonb_strip_nulls(jsonb_build_object('id', id, 'taskId', task_id, 'backend', backend,
          'minMemoryGb', min_memory_gb, 'enqueuedAt', enqueued_at, 'dataClass', data_class))::text AS data,
          lease_generation::text AS generation`;
            const [row] = yield* decodeClaims(rows);
            return row === undefined
              ? null
              : { generation: row.generation, job: row.data, worker };
          })
        ),
      enqueue: Effect.fnUntraced(function* enqueue(input) {
        const job = yield* decodeWorkerJob(input);
        const inserted =
          yield* sql`INSERT INTO model_worker_jobs (id, task_id, backend, min_memory_gb, enqueued_at, data_class)
        VALUES (${job.id}, ${job.taskId}, ${job.backend}, ${job.minMemoryGb}, ${job.enqueuedAt}, ${job.dataClass ?? null})
        ON CONFLICT (id) DO NOTHING RETURNING id`;
        return inserted.length === 1;
      }),
      finish: Effect.fnUntraced(function* finish(lease, status) {
        const completed =
          yield* sql`UPDATE model_worker_jobs SET status = ${status}
        WHERE id = ${lease.job.id} AND status = 'leased' AND worker_id = ${deviceId(lease.worker)}
          AND lease_generation = ${lease.generation}::bigint RETURNING id`;
        if (completed.length !== 1) {
          return yield* missingLease(lease);
        }
      }),
      holdsLease: (lease) =>
        Effect.map(
          sql`SELECT id FROM model_worker_jobs
        WHERE id = ${lease.job.id} AND status = 'leased' AND worker_id = ${deviceId(lease.worker)}
          AND lease_generation = ${lease.generation}::bigint`,
          (rows) => rows.length === 1
        ),
      isDeviceLeased: (id) =>
        Effect.map(
          sql`SELECT id FROM model_worker_jobs
        WHERE worker_id = ${id} AND status IN ('leased', 'resume-failed')`,
          (rows) => rows.length > 0
        ),
      listQueuedJobs: Effect.flatMap(
        sql`SELECT jsonb_strip_nulls(jsonb_build_object(
        'id', id, 'taskId', task_id, 'backend', backend, 'minMemoryGb', min_memory_gb,
        'enqueuedAt', enqueued_at, 'dataClass', data_class))::text AS data
        FROM model_worker_jobs WHERE status = 'queued' ORDER BY enqueued_at, id`,
        decodeJobs
      ).pipe(Effect.map((rows) => rows.map(({ data }) => data))),
      recoverDeviceLease: Effect.fnUntraced(
        function* recoverDeviceLease(id, confirmation) {
          yield* validateRecovery(confirmation);
          const recovered =
            yield* sql`UPDATE model_worker_jobs SET status = 'interrupted'
        WHERE worker_id = ${id} AND status IN ('leased', 'resume-failed') RETURNING id`;
          return recovered.length === 1;
        }
      ),
      requeue: Effect.fnUntraced(function* requeue(lease) {
        const released =
          yield* sql`UPDATE model_worker_jobs SET status = 'queued', worker_id = NULL
        WHERE id = ${lease.job.id} AND status = 'leased' AND worker_id = ${deviceId(lease.worker)}
          AND lease_generation = ${lease.generation}::bigint RETURNING id`;
        if (released.length !== 1) {
          return yield* missingLease(lease);
        }
      }),
    });
  })
);
