import { it } from "@effect/vitest";
import { fakeLayer, fakePostgres } from "@homelab/pg/fake";
import { Deferred, Effect, Fiber, Layer } from "effect";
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

const coordinatorLayer = (serving: ServingController["Service"]) =>
  WorkerCoordinatorLive.pipe(
    Layer.provide(
      Layer.merge(
        InMemoryWorkerQueue,
        Layer.succeed(ServingController, serving)
      )
    )
  );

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
        coordinator.enqueue({ ...cuda, minMemoryGb: 9 })
      );
      expect(unsupported._tag).toBe("Failure");
      expect(yield* coordinator.runNext(() => Effect.void)).toBeNull();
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
          columns: [{ name: "data" }],
          rows: [[JSON.stringify(mlx)]],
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
      const lease = yield* queue.claim(worker);
      expect(lease).toEqual({ worker, job: mlx });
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
      expect(statements[3]?.parameters).toEqual([
        worker.id,
        worker.backend,
        Buffer.from([0, 0, 0, worker.memoryGb]).toString("utf-8"),
        worker.id,
      ]);
      expect(statements[5]?.parameters).toEqual([
        "succeeded",
        mlx.id,
        worker.id,
      ]);
    }).pipe(
      Effect.provide(PostgresWorkerQueue.pipe(Layer.provide(fakeLayer(fake))))
    );
  }
);
