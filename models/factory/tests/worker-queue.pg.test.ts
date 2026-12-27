import { readFileSync } from "node:fs";

import { it } from "@effect/vitest";
import { DEFAULT_PG_CONFIG } from "@homelab/pg/config";
import { layer } from "@homelab/pg/live";
import { Postgres } from "@homelab/pg/postgres";
import { Effect, Layer, Random, Redacted } from "effect";
import { expect } from "vitest";

import { PostgresWorkerQueue, WorkerQueue } from "../src/coordinator.ts";
import type { WorkerJob } from "../src/coordinator.ts";

const databaseUrl = process.env["MODEL_FACTORY_TEST_DATABASE_URL"];

it.effect.skipIf(!databaseUrl)(
  "serializes aliases and preserves durable fences in disposable Postgres",
  () => {
    const database = layer({
      ...DEFAULT_PG_CONFIG,
      url: Redacted.make(databaseUrl ?? ""),
    });
    const services = PostgresWorkerQueue.pipe(Layer.provideMerge(database));
    return Effect.gen(function* testPostgresFencing() {
      const queue = yield* WorkerQueue;
      const { sql, transaction } = yield* Postgres;
      const namespace = `model_worker_test_${yield* Random.nextIntBetween(0, 1_000_000_000)}`;
      const inSchema = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        transaction(
          sql`SET LOCAL search_path TO ${sql(namespace)}`.pipe(
            Effect.andThen(effect)
          )
        );
      const migration = (name: string) =>
        readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf-8")
          .split(";")
          .map((statement) => statement.trim())
          .filter(
            (statement) =>
              statement !== "" &&
              statement !== "BEGIN" &&
              statement !== "COMMIT"
          );
      yield* Effect.acquireUseRelease(
        sql`CREATE SCHEMA ${sql(namespace)}`,
        () =>
          Effect.gen(function* exerciseQueue() {
            for (const name of [
              "001_model_factory_outcomes.sql",
              "003_model_worker_data_class.sql",
            ]) {
              yield* inSchema(
                Effect.forEach(
                  migration(name),
                  (statement) => sql.unsafe(statement),
                  { discard: true }
                )
              );
            }
            const job: WorkerJob = {
              backend: "cuda",
              dataClass: "private-eval",
              enqueuedAt: 1,
              id: "one",
              minMemoryGb: 1,
              taskId: "gavin-review",
            };
            const first = {
              backend: "cuda",
              id: "first-alias",
              memoryGb: 4,
              physicalDeviceId: "fixture-device",
            } as const;
            const second = { ...first, id: "second-alias" };
            const next = { ...job, enqueuedAt: 2, id: "two" };
            yield* inSchema(queue.enqueue(job));
            yield* inSchema(queue.enqueue(next));
            expect(yield* inSchema(queue.listQueuedJobs)).toEqual([job, next]);
            const claims = yield* Effect.all(
              [
                inSchema(queue.claim(first, job.id)),
                inSchema(queue.claim(second, job.id)),
              ],
              { concurrency: 2 }
            );
            const lease = claims.find((claim) => claim !== null);
            expect(claims.filter(Boolean)).toHaveLength(1);
            if (!lease) {
              return yield* Effect.die("No claim");
            }
            expect(lease.job).toEqual(job);
            expect(yield* inSchema(queue.claim(second))).toBeNull();
            expect(yield* inSchema(queue.holdsLease(lease))).toBe(true);
            yield* inSchema(queue.requeue(lease));
            const replacement = yield* inSchema(
              queue.claim(lease.worker, job.id)
            );
            expect(replacement).toMatchObject({ generation: "2" });
            if (!replacement) {
              return yield* Effect.die("No replacement claim");
            }
            expect(yield* inSchema(queue.holdsLease(lease))).toBe(false);
            expect(
              (yield* Effect.result(inSchema(queue.requeue(lease))))._tag
            ).toBe("Failure");
            expect(
              (yield* Effect.result(inSchema(queue.finish(lease, "succeeded"))))
                ._tag
            ).toBe("Failure");
            yield* inSchema(queue.finish(replacement, "resume-failed"));
            expect(yield* inSchema(queue.claim(second))).toBeNull();
            const confirmation = {
              confirmedJobStopped: true,
              confirmedServingHealthy: true,
              reason: "Fixture operator verified stop and serving",
            } as const;
            expect(
              yield* inSchema(
                queue.recoverDeviceLease(first.physicalDeviceId, confirmation)
              )
            ).toBe(true);
            expect(
              yield* inSchema(
                queue.recoverDeviceLease(first.physicalDeviceId, confirmation)
              )
            ).toBe(false);
            expect(yield* inSchema(queue.claim(second, next.id))).toMatchObject(
              { job: next, worker: second }
            );
            expect(
              yield* Effect.result(inSchema(queue.finish(lease, "succeeded")))
            ).toMatchObject({
              _tag: "Failure",
              failure: { _tag: "WorkerError" },
            });
          }),
        () => sql`DROP SCHEMA ${sql(namespace)} CASCADE`
      );
    }).pipe(Effect.provide(services));
  }
);
