import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { submitBacklogItem } from "../../server/ingest/backlog.ts";
import { PgKnowledgeSink } from "../../server/ingest/knowledge-sink.ts";
import { PgIngestStore } from "../../server/ingest/pg-store.ts";
import { createPipelineHandler } from "../../server/ingest/pipeline-worker.ts";
import { BACKLOG_METRICS_SQL } from "../../server/ingest/queue.ts";
import { runWorkerCycle } from "../../server/ingest/worker.ts";
import { sqlQuery } from "../../server/postgres.ts";
import { PgRetrievalStore } from "../../server/retrieval/pg-store.ts";
import { resolveEmbeddingWorkerConfig } from "../../src/embed/engine.ts";
import { createFakeEmbeddingProvider } from "../../src/embed/providers.ts";
import { documentIdFor } from "../../src/git/sync.ts";
import { makeTestSql, migrateDatabase } from "../live-fixtures.ts";
import { hasLiveDb, withFreshDatabase } from "../retrieval/live-db.ts";
import { makeWorkerConfig, noopLogger } from "./helpers.ts";

it.skipIf(!hasLiveDb)(
  "live postgres: backlog metrics use narrow indexes instead of scanning retained history",
  async () => {
    await withFreshDatabase(async (url) => {
      await migrateDatabase(url);
      const runtime = await makeTestSql(url);
      const query = sqlQuery(runtime);
      try {
        await Effect.runPromise(
          query(`INSERT INTO ingest_job
  (id, kind, idempotency_key, source_id, namespace, payload, status, finished_at)
SELECT i::text, 'document-version', i::text, 'fixture', 'personal', '{}',
  'succeeded', to_timestamp(i)
FROM generate_series(1, 10000) AS i`)
        );
        await Effect.runPromise(query("ANALYZE ingest_job"));
        const rows = await Effect.runPromise(
          query(`EXPLAIN (COSTS OFF) ${BACKLOG_METRICS_SQL}`)
        );
        const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
        assert.match(
          plan,
          /Index Only Scan using ingest_job_backlog_outstanding/u
        );
        assert.match(
          plan,
          /Index Only Scan using ingest_job_backlog_latest_success/u
        );
        assert.doesNotMatch(plan, /Seq Scan on ingest_job/u);
        assert.deepEqual(await new PgIngestStore(query).backlogMetrics(), {
          depth: 0,
          lastSuccessSeconds: 10_000,
          oldestOutstandingSeconds: null,
        });
      } finally {
        await runtime.dispose();
      }
    });
  }
);

it.skipIf(!hasLiveDb)(
  "live postgres: personal chunks stay in personal, revert, audit, and delete",
  async () => {
    await withFreshDatabase(async (url) => {
      await migrateDatabase(url);
      const runtime = await makeTestSql(url);
      const query = sqlQuery(runtime);
      try {
        const provider = await Effect.runPromise(createFakeEmbeddingProvider());
        const store = new PgIngestStore(query);
        assert.deepEqual(await store.backlogMetrics(), {
          depth: 0,
          lastSuccessSeconds: null,
          oldestOutstandingSeconds: null,
        });
        const sink = new PgKnowledgeSink(runtime, {
          config: await Effect.runPromise(
            resolveEmbeddingWorkerConfig({ provider })
          ),
        });
        const retrieval = new PgRetrievalStore(query, { provider });
        const search = async (namespace: string, term: string) => {
          const found = await retrieval.search({
            filters: { includeSuperseded: false, sourceIds: [], tags: [] },
            limitPerChannel: 10,
            namespace,
            query: term,
            queryEmbedding: await Effect.runPromise(
              provider.embed([term])
            ).then(([vector]) => [...(vector ?? [])]),
          });
          return [...found.bm25, ...found.vector].map((c) => c.chunk.text);
        };
        const has = async (namespace: string, term: string) => {
          const texts = await search(namespace, term);
          return texts.some((text) => text.includes(term));
        };
        const submit = async (content: string) => {
          const result = await submitBacklogItem(store, {
            content,
            externalId: "diary.md",
            sourceId: "manual",
          });
          await runWorkerCycle({
            config: makeWorkerConfig(),
            handler: createPipelineHandler({ manifests: sink, sink, store }),
            logger: noopLogger,
            store,
          });
          return result;
        };

        // A Git path spelling the backlog item's corpus id must not block it.
        await sink.processDocumentVersion({
          commit: null,
          content: "git copy",
          documentId: documentIdFor("personal", "manual/diary.md"),
          externalId: "manual/diary.md",
          format: "markdown",
          namespace: "personal",
          source: "git",
          title: null,
          url: null,
          versionId: "git-diary-v1",
        });

        const first = await submit("zanzibar travel plans");
        assert.equal((await store.getJob(first.job.jobId))?.error, null);
        assert.equal((await submit("zanzibar travel plans")).duplicate, true);
        for (const namespace of ["default", "homelab-docs"]) {
          assert.deepEqual(await search(namespace, "zanzibar"), []);
        }
        assert.ok(await has("personal", "zanzibar"));

        await submit("reykjavik travel plans");
        await submit("zanzibar travel plans");
        const live = await search("personal", "travel");
        assert.ok(live.length > 0);
        assert.ok(live.every((text) => !text.includes("reykjavik")));

        await Effect.runPromise(
          query(
            "UPDATE ingest_job SET finished_at = now() - interval '30 days'"
          )
        );
        assert.equal(await store.pruneFinished(14), 0);
        const items = await store.listBacklog({ limit: 10 });
        assert.equal(items.length, 3);
        assert.ok(
          items.every(
            (item) =>
              item.status === "succeeded" && item.externalId === "diary.md"
          )
        );
        const drained = await store.backlogMetrics();
        assert.equal(drained.depth, 0);
        assert.equal(drained.oldestOutstandingSeconds, null);
        const lastSuccess = Math.max(
          ...items.map((item) => Date.parse(item.finishedAt ?? ""))
        );
        assert.ok(
          Math.abs((drained.lastSuccessSeconds ?? 0) * 1000 - lastSuccess) < 1
        );

        assert.equal(
          (await store.deleteSource("manual", "personal")).documentsTombstoned,
          1
        );
        assert.ok(!(await has("personal", "zanzibar")));
        await submit("zanzibar travel plans");
        assert.ok(await has("personal", "zanzibar"));

        const queued = await submitBacklogItem(store, {
          content: "still queued",
          externalId: "queued.md",
          sourceId: "manual",
        });
        await store.claim({ limit: 1, workerId: "mid-run" });
        const active = await store.backlogMetrics();
        assert.equal(active.depth, 1);
        assert.ok(
          Math.abs(
            (active.oldestOutstandingSeconds ?? 0) * 1000 -
              Date.parse(queued.job.enqueuedAt)
          ) < 1
        );
        assert.ok(active.lastSuccessSeconds !== null);
        await store.deleteSource("manual", "personal");
        assert.deepEqual(await store.listBacklog({ limit: 10 }), []);
      } finally {
        await runtime.dispose();
      }
    });
  }
);
