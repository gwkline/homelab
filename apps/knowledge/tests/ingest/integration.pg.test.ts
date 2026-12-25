import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { Effect } from "effect";
import type { Pool } from "pg";

import { createFixtureHandler } from "../../server/ingest/fixture-worker.ts";
import { PgIngestStore } from "../../server/ingest/pg-store.ts";
import type { QueueDbClient } from "../../server/ingest/pg-store.ts";
import { runWorkerCycle } from "../../server/ingest/worker.ts";
import {
  KNOWLEDGE_SCHEMA_VERSION,
  readSchemaVersionWith,
} from "../../src/schema/index.ts";
import { migrateDatabase } from "../live-fixtures.ts";
import { makeIngestInput, makeWorkerConfig, noopLogger } from "./helpers.ts";
/**
 * Live-Postgres queue tests, run only when DATABASE_URL is set. Covers what
 * the memory store can only mirror: SKIP LOCKED concurrency, UNIQUE dedupe,
 * real retry/dead-letter transitions, and crash recovery. Data is namespaced
 * per run and cleaned up.
 */

const hasLiveDb = Boolean(process.env["DATABASE_URL"]);

const createPgPool = async (connectionString: string): Promise<Pool> => {
  const { default: pg } = await import("pg");
  return new pg.Pool({ connectionString });
};

const wrapClient = (pool: Pool): QueueDbClient => ({
  query: async (text, params) => {
    const result = await pool.query(text, params);
    return { rows: (result.rows ?? []) as Record<string, unknown>[] };
  },
});

const testInput = (run: string, index: number) =>
  makeIngestInput({
    contentHash: randomUUID().replaceAll("-", ""),
    externalId: `docs/it-${index}.md`,
    idempotencyKey: `${run}-evt-${index}`,
    namespace: `it-${run}`,
    source: {
      kind: "github",
      path: `docs/it-${index}.md`,
      ref: "main",
      repo: "gwkline/homelab",
      sourceId: `${run}-source`,
      url: "https://github.com/gwkline/homelab",
    },
    version: { commit: `c${index}`, versionId: `v${index}` },
  });

const cleanupRun = async (pool: Pool, run: string): Promise<void> => {
  const prefix = `${run}-%`;
  await pool.query("DELETE FROM ingest_job WHERE source_id LIKE $1", [
    `${prefix}%`,
  ]);
  await pool.query("DELETE FROM ingest_document WHERE source_id LIKE $1", [
    `${prefix}%`,
  ]);
  await pool.query("DELETE FROM ingest_source WHERE source_id LIKE $1", [
    `${prefix}%`,
  ]);
};

/** Drain-claim loop for one racer: claim until the queue is empty. */
const claimLoop = async (
  store: PgIngestStore,
  workerId: string
): Promise<string[]> => {
  const claimed: string[] = [];
  for (;;) {
    const jobs = await store.claim({ limit: 2, workerId });
    if (jobs.length === 0) {
      break;
    }
    claimed.push(...jobs.map((job) => job.jobId));
  }
  return claimed;
};

test(
  "live postgres: schema applies and the store pings",
  { skip: hasLiveDb ? false : "DATABASE_URL is not set" },
  async () => {
    const databaseUrl = process.env["DATABASE_URL"] ?? "";
    const pool = await createPgPool(databaseUrl);
    try {
      const store = new PgIngestStore(wrapClient(pool));
      await migrateDatabase(databaseUrl);
      await store.ping();
      assert.equal(
        await Effect.runPromise(
          readSchemaVersionWith((text) =>
            Effect.promise(() => wrapClient(pool).query(text, [])).pipe(
              Effect.map(({ rows }) => rows)
            )
          )
        ),
        KNOWLEDGE_SCHEMA_VERSION
      );
    } finally {
      await pool.end();
    }
  }
);

test(
  "live postgres: concurrent claims never hand one job to two workers",
  { skip: hasLiveDb ? false : "DATABASE_URL is not set" },
  async () => {
    const databaseUrl = process.env["DATABASE_URL"] ?? "";
    const run = randomUUID().slice(0, 8);
    const pool = await createPgPool(databaseUrl);
    try {
      const store = new PgIngestStore(wrapClient(pool));
      await migrateDatabase(databaseUrl);
      for (let i = 0; i < 12; i += 1) {
        await store.enqueueIngest(testInput(run, i));
      }
      // Three independent connections race for the same rows.
      const pools = [
        await createPgPool(databaseUrl),
        await createPgPool(databaseUrl),
        await createPgPool(databaseUrl),
      ];
      const racers = pools.map((p, index) =>
        claimLoop(new PgIngestStore(wrapClient(p)), `race-worker-${index}`)
      );
      const results = await Promise.all(racers);
      const all = results.flat().toSorted();
      assert.equal(all.length, 12, "every job claimed exactly once in total");
      assert.equal(
        new Set(all).size,
        12,
        "no job was claimed by two workers (FOR UPDATE SKIP LOCKED)"
      );
      for (const p of pools) {
        await p.end();
      }
    } finally {
      await cleanupRun(pool, run);
      await pool.end();
    }
  }
);

test(
  "live postgres: duplicate requests collapse to one job row",
  { skip: hasLiveDb ? false : "DATABASE_URL is not set" },
  async () => {
    const databaseUrl = process.env["DATABASE_URL"] ?? "";
    const run = randomUUID().slice(0, 8);
    const pool = await createPgPool(databaseUrl);
    try {
      const store = new PgIngestStore(wrapClient(pool));
      await migrateDatabase(databaseUrl);
      const input = testInput(run, 0);
      const sequential = await store.enqueueIngest(input);
      assert.equal(
        sequential.duplicate,
        false,
        "a fresh job is not a duplicate"
      );
      const duplicate = await store.enqueueIngest(input);
      assert.equal(duplicate.duplicate, true);
      assert.equal(duplicate.job.jobId, sequential.job.jobId);
      // Concurrent duplicate enqueues race the UNIQUE constraint.
      const [a, b] = await Promise.all([
        store.enqueueIngest(input),
        store.enqueueIngest(input),
      ]);
      assert.equal(a.job.jobId, sequential.job.jobId);
      assert.equal(b.job.jobId, sequential.job.jobId);
      const counted = await pool.query(
        "SELECT COUNT(*)::int AS n FROM ingest_job WHERE idempotency_key = $1",
        [a.job.idempotencyKey]
      );
      assert.equal(counted.rows[0]?.["n"], 1);
    } finally {
      await cleanupRun(pool, run);
      await pool.end();
    }
  }
);

test(
  "live postgres: failed attempts retry with backoff and dead-letter",
  { skip: hasLiveDb ? false : "DATABASE_URL is not set" },
  async () => {
    const databaseUrl = process.env["DATABASE_URL"] ?? "";
    const run = randomUUID().slice(0, 8);
    const pool = await createPgPool(databaseUrl);
    try {
      const store = new PgIngestStore(wrapClient(pool), {
        defaultMaxAttempts: 2,
      });
      await migrateDatabase(databaseUrl);
      const { job } = await store.enqueueIngest(testInput(run, 0));

      const [claimed] = await store.claim({ limit: 1, workerId: "w1" });
      assert.equal(claimed?.jobId, job.jobId);
      assert.equal(
        await store.fail("w1", job.jobId, "boom-1", 0),
        "retryable",
        "attempt 1 with zero backoff is immediately claimable"
      );
      const [second] = await store.claim({ limit: 1, workerId: "w2" });
      assert.equal(second?.attempts, 2);
      assert.equal(
        await store.fail("w2", job.jobId, "boom-2", 0),
        "dead",
        "attempts exhausted dead-letters the job"
      );
      const dead = await store.getJob(job.jobId);
      assert.equal(dead?.status, "dead");
      assert.equal(dead?.error, "boom-2");
      assert.equal(
        (await store.claim({ limit: 5, workerId: "w3" })).length,
        0,
        "dead jobs are not claimable"
      );
      assert.equal(
        await store.complete("w2", job.jobId, {
          chunksIngested: 1,
          documentsIngested: 1,
        }),
        false,
        "a dead job cannot be completed"
      );
    } finally {
      await cleanupRun(pool, run);
      await pool.end();
    }
  }
);

test(
  "live postgres: crash recovery re-runs the job without double-publishing",
  { skip: hasLiveDb ? false : "DATABASE_URL is not set" },
  async () => {
    const databaseUrl = process.env["DATABASE_URL"] ?? "";
    const run = randomUUID().slice(0, 8);
    const pool = await createPgPool(databaseUrl);
    try {
      const store = new PgIngestStore(wrapClient(pool));
      await migrateDatabase(databaseUrl);
      const input = testInput(run, 0);
      const { job } = await store.enqueueIngest(input);

      // Worker A claims and publishes, then crashes before completing.
      const [claimed] = await store.claim({ limit: 1, workerId: "crashy" });
      assert.equal(claimed?.jobId, job.jobId);
      assert.equal(claimed?.payload.kind, "document");
      if (claimed?.payload.kind !== "document") {
        throw new Error("expected a document payload");
      }
      assert.equal(
        await store.publishDocumentVersion(claimed.payload.document, 3),
        true
      );
      // Simulate the crash: no heartbeat, no completion.
      await pool.query(
        "UPDATE ingest_job SET heartbeat_at = now() - interval '2 hours' WHERE id = $1",
        [job.jobId]
      );
      assert.equal(await store.recoverStale(3600), 1);
      const reset = await store.getJob(job.jobId);
      assert.equal(reset?.status, "pending");

      // The replacement worker re-runs the fixture handler to completion.
      const cycle = await runWorkerCycle({
        config: makeWorkerConfig({ claimBatchSize: 1, leaseSeconds: 3600 }),
        handler: createFixtureHandler(),
        logger: noopLogger,
        store,
        workerId: "replacement",
      });
      assert.equal(cycle.completed, 1);
      const done = await store.getJob(job.jobId);
      assert.equal(done?.status, "succeeded");
      assert.equal(
        done?.documentsIngested,
        0,
        "the re-run published nothing new (idempotent version identity)"
      );
      const published = await pool.query(
        "SELECT COUNT(*)::int AS n FROM ingest_document WHERE source_id = $1",
        [input.source.sourceId]
      );
      assert.equal(
        published.rows[0]?.["n"],
        1,
        "exactly one document version exists after crash recovery"
      );
    } finally {
      await cleanupRun(pool, run);
      await pool.end();
    }
  }
);

test(
  "live postgres: the fixture worker drains jobs end to end",
  { skip: hasLiveDb ? false : "DATABASE_URL is not set" },
  async () => {
    const databaseUrl = process.env["DATABASE_URL"] ?? "";
    const run = randomUUID().slice(0, 8);
    const pool = await createPgPool(databaseUrl);
    try {
      const store = new PgIngestStore(wrapClient(pool));
      await migrateDatabase(databaseUrl);
      for (let i = 0; i < 4; i += 1) {
        await store.enqueueIngest(testInput(run, i));
      }
      const cycle = await runWorkerCycle({
        config: makeWorkerConfig({ claimBatchSize: 10, leaseSeconds: 3600 }),
        handler: createFixtureHandler(),
        logger: noopLogger,
        store,
        workerId: "fixture-e2e",
      });
      assert.equal(cycle.claimed, 4);
      assert.equal(cycle.completed, 4);
      const sources = await store.listSources();
      const entry = sources.find((s) => s.sourceId === `${run}-source`);
      assert.ok(entry);
      assert.equal(entry.documentCount, 4);
      assert.ok((entry.chunkCount ?? 0) >= 4);
      assert.ok(entry.lastSyncAt !== null);

      const registered = await store.getSource(`${run}-source`);
      assert.ok(registered !== null, "getSource reads the registered row");
      assert.equal(registered.sourceId, `${run}-source`);
      assert.equal(registered.namespace, `it-${run}`);
      assert.equal(
        await store.getSource(`${run}-missing`),
        null,
        "getSource is null for unknown ids"
      );
    } finally {
      await cleanupRun(pool, run);
      await pool.end();
    }
  }
);

test(
  "live postgres: finished jobs drop their text, and old ones are pruned",
  { skip: hasLiveDb ? false : "DATABASE_URL is not set" },
  async () => {
    const databaseUrl = process.env["DATABASE_URL"] ?? "";
    const run = randomUUID().slice(0, 8);
    const pool = await createPgPool(databaseUrl);
    try {
      const store = new PgIngestStore(wrapClient(pool));
      await migrateDatabase(databaseUrl);
      const sourceId = `${run}-source`;
      const version = (n: number) => ({
        content: `# Doc ${n}\n\nprivate body ${run}`,
        documentId: `${run}-doc-${n}`,
        externalId: `docs/${n}.md`,
        namespace: `it-${run}`,
        provenance: null,
        source: "git",
        versionId: `${run}-v${n}`,
      });
      const older = await store.enqueueDocumentVersion(version(1), sourceId);
      const newer = await store.enqueueDocumentVersion(version(2), sourceId);
      const claimed = await store.claim({ limit: 10, workerId: run });
      for (const job of claimed) {
        await store.complete(run, job.jobId, {
          chunksIngested: 1,
          documentsIngested: 1,
        });
      }
      const ids = [older.job.jobId, newer.job.jobId];
      const { rows } = await pool.query(
        "SELECT payload FROM ingest_job WHERE id = ANY($1) ORDER BY id",
        [ids]
      );
      assert.equal(rows.length, 2);
      for (const row of rows) {
        const documentVersion = row["payload"]?.documentVersion;
        assert.equal(documentVersion?.content, undefined, "text is dropped");
        assert.ok(documentVersion?.documentId, "metadata stays");
      }

      await pool.query(
        "UPDATE ingest_job SET finished_at = now() - make_interval(days => $2) WHERE id = $1",
        [older.job.jobId, 30]
      );
      await pool.query(
        "UPDATE ingest_job SET finished_at = now() - make_interval(days => $2) WHERE id = $1",
        [newer.job.jobId, 29]
      );
      await store.pruneFinished(14);
      assert.equal(await store.getJob(older.job.jobId), null);
      assert.equal(
        (await store.getJob(newer.job.jobId))?.status,
        "succeeded",
        "the source's latest sync survives the prune"
      );
    } finally {
      await cleanupRun(pool, run);
      await pool.end();
    }
  }
);
