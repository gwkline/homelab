import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { sqlQuery } from "../server/postgres.ts";
import { backfillEmbeddings } from "../src/embed/backfill.ts";
import { resolveEmbeddingWorkerConfig } from "../src/embed/engine.ts";
import {
  createFakeEmbeddingProvider,
  embeddingProviderError,
} from "../src/embed/providers.ts";
import {
  insertChunkFixtures,
  makeTestSql,
  migrateDatabase,
} from "./live-fixtures.ts";
import { hasLiveDb, withFreshDatabase } from "./retrieval/live-db.ts";

const provider = await Effect.runPromise(createFakeEmbeddingProvider());
const config = await Effect.runPromise(
  resolveEmbeddingWorkerConfig({ provider, maxRetries: 0 })
);
const options = { batchSize: 2, dryRun: false, maxFailures: 0 };

it("dry-run scans without invoking the model; provider failures stop after the budget is exceeded", async () => {
  let attempts = 0;
  const query = (
    text: string
  ): Effect.Effect<readonly Record<string, unknown>[]> =>
    Effect.sync(() => {
      if (text.startsWith("SELECT count")) {
        return [{ remaining: "4" }];
      }
      assert.match(text, /^SELECT chunk_id/u);
      return ["a", "b"].map((chunk_id) => ({
        chunk_id,
        content_hash: chunk_id,
        text: "hello",
      }));
    });
  const failing = {
    ...config,
    provider: {
      ...provider,
      embed: () => {
        attempts += 1;
        return Effect.fail(embeddingProviderError("network", "offline"));
      },
    },
  };
  const dryRun = await Effect.runPromise(
    backfillEmbeddings(query, failing, {
      ...options,
      dryRun: true,
      maxChunks: 2,
    })
  );
  assert.deepEqual(dryRun, {
    failed: 0,
    lastChunkId: "b",
    model: provider.model,
    remaining: 4,
    scanned: 2,
    updated: 0,
  });
  assert.equal(attempts, 0);
  const summary = await Effect.runPromise(
    backfillEmbeddings(query, failing, options)
  );
  assert.deepEqual(summary, {
    failed: 2,
    lastChunkId: "b",
    model: provider.model,
    remaining: 4,
    scanned: 2,
    updated: 0,
  });
  assert.equal(attempts, 1);
});

it.skipIf(!hasLiveDb)(
  "backfill persists batches and resumes by cursor or by model tag",
  async () => {
    await withFreshDatabase(async (url) => {
      await migrateDatabase(url);
      const runtime = await makeTestSql(url);
      try {
        await runtime.runPromise(
          insertChunkFixtures(
            ["a", "b", "c", "d", "e"].map((chunkId, index) => ({
              chunkId,
              documentId: `doc-${chunkId}`,
              namespace: chunkId === "e" ? "other" : "ops",
              superseded: chunkId === "d",
              text: `Chunk ${index}`,
            }))
          )
        );
        const query = sqlQuery(runtime);
        const scope = { ...options, namespace: "ops" };
        const first = await Effect.runPromise(
          backfillEmbeddings(query, config, { ...scope, maxChunks: 2 })
        );
        assert.deepEqual(first, {
          failed: 0,
          lastChunkId: "b",
          model: provider.model,
          remaining: 1,
          scanned: 2,
          updated: 2,
        });
        const second = await Effect.runPromise(
          backfillEmbeddings(query, config, { ...scope, cursor: "b" })
        );
        assert.deepEqual(second, {
          failed: 0,
          lastChunkId: "c",
          model: provider.model,
          remaining: 0,
          scanned: 1,
          updated: 1,
        });
        const repeat = await Effect.runPromise(
          backfillEmbeddings(query, config, scope)
        );
        assert.equal(repeat.scanned, 0);
        const rows = await Effect.runPromise(
          query(
            "SELECT chunk_id, embedding_model FROM chunks ORDER BY chunk_id"
          )
        );
        assert.deepEqual(
          rows.map((row) => row["embedding_model"]),
          [provider.model, provider.model, provider.model, null, null]
        );
      } finally {
        await runtime.dispose();
      }
    });
  }
);
