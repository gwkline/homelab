import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { PgIngestStore } from "../../server/ingest/pg-store.ts";
import { SourceNotFoundError } from "../../server/ingest/store.ts";
import { sqlQuery } from "../../server/postgres.ts";
import { PgRetrievalStore } from "../../server/retrieval/pg-store.ts";
import { resolveEmbeddingWorkerConfig } from "../../src/embed/engine.ts";
import { createFakeEmbeddingProvider } from "../../src/embed/providers.ts";
import { deriveSourceKey } from "../../src/git/sync.ts";
import { processDocumentVersion } from "../../src/ingest/index.ts";
import { makeTestSql, migrateDatabase } from "../live-fixtures.ts";
import { hasLiveDb, withFreshDatabase } from "../retrieval/live-db.ts";
import { bearer, createHarness, makeIngestInput } from "./helpers.ts";

it("requires auth, scopes deletion by namespace, and retires queued work", async () => {
  const { app, store } = createHarness();
  const input = makeIngestInput();
  const { job } = await store.enqueueIngest(input);
  await store.publishDocumentVersion(input, 3);
  const { sourceId } = input.source;
  const path = `/v1/sources/${sourceId}`;
  try {
    assert.equal((await app.request(path, { method: "DELETE" })).status, 401);
    const remove = (route: string) =>
      app.request(route, { headers: bearer(), method: "DELETE" });
    assert.equal(
      (await remove(`/v1/corpora/not-this/sources/${sourceId}`)).status,
      404
    );
    const response = await remove(
      `/v1/corpora/${input.namespace}/sources/${sourceId}`
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      deleted: true,
      documentsTombstoned: 1,
      sourceId,
    });
    assert.equal(await store.getSource(sourceId), null);
    assert.equal((await store.getJob(job.jobId))?.error, "source deleted");
    assert.equal((await remove(path)).status, 404);
    await store.enqueueIngest(
      makeIngestInput({ source: { ...input.source, sourceId: "empty" } })
    );
    const empty = await remove("/v1/sources/empty");
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), {
      deleted: true,
      documentsTombstoned: 0,
      sourceId: "empty",
    });
  } finally {
    await app.dispose();
  }
});

it.skipIf(!hasLiveDb)(
  "Postgres removes the source and its manifest and hides tombstoned chunks",
  async () => {
    await withFreshDatabase(async (url) => {
      await migrateDatabase(url);
      const runtime = await makeTestSql(url);
      const query = sqlQuery(runtime);
      const store = new PgIngestStore(query);
      try {
        const provider = await Effect.runPromise(createFakeEmbeddingProvider());
        const config = await Effect.runPromise(
          resolveEmbeddingWorkerConfig({ provider })
        );
        const content = "Restart the walreceiver after failover.";
        const input = makeIngestInput({
          contentHash: createHash("sha256").update(content).digest("hex"),
        });
        const {
          namespace,
          source: { sourceId },
        } = input;
        const { job } = await store.enqueueIngest(input);
        const persist = () =>
          runtime.runPromise(
            processDocumentVersion(
              {
                content,
                documentId: "fixture-doc",
                externalId: input.externalId,
                namespace,
                source: "git",
                versionId: input.version.versionId,
              },
              { config }
            )
          );
        await persist();
        await store.publishDocumentVersion(input, 1);
        const mirror = {
          ...input,
          source: {
            ...input.source,
            kind: "web" as const,
            sourceId: "web-mirror",
          },
        };
        await store.publishDocumentVersion(mirror, 1);
        const finished = await store.enqueueIngest({
          ...input,
          idempotencyKey: "completed-before-deletion",
        });
        const workerId = "source-delete-test";
        await store.claim({ limit: 2, workerId });
        assert.equal(
          await store.complete(workerId, finished.job.jobId, {
            chunksIngested: 1,
            documentsIngested: 1,
          }),
          true
        );
        assert.equal(
          await store.fail(workerId, job.jobId, "try again", 0),
          "retryable"
        );
        const key = deriveSourceKey({
          namespace,
          ref: "main",
          repositoryUrl: "https://github.com/gwkline/homelab",
        });
        await Effect.runPromise(
          query(
            "INSERT INTO git_source_manifest (source_key, entries) VALUES ($1, '{}')",
            [key]
          )
        );
        const retrieval = new PgRetrievalStore(query, { provider });
        const search = () =>
          retrieval.search({
            filters: {
              includeSuperseded: false,
              pathPrefixes: [],
              sourceIds: [],
              tags: [],
            },
            limitPerChannel: 10,
            namespace,
            query: "walreceiver",
            queryEmbedding: null,
          });
        assert.equal((await search()).bm25.length, 1);
        await assert.rejects(
          store.deleteSource(sourceId, "wrong"),
          SourceNotFoundError
        );
        assert.deepEqual(await store.deleteSource(sourceId, namespace), {
          deleted: true,
          documentsTombstoned: 1,
          sourceId,
        });
        assert.equal((await search()).bm25.length, 0);
        assert.equal(await store.getSource(sourceId), null);
        assert.equal((await store.getJob(job.jobId))?.status, "dead");
        const [state] = await Effect.runPromise(
          query(`SELECT
        (SELECT count(*)::int FROM chunks WHERE valid_to IS NULL) AS live_chunks,
        (SELECT count(*)::int FROM ingest_document) AS ledger,
        (SELECT count(*)::int FROM git_source_manifest) AS manifests`)
        );
        assert.deepEqual(state, { ledger: 1, live_chunks: 0, manifests: 0 });
        await assert.rejects(store.deleteSource(sourceId), SourceNotFoundError);
        await assert.rejects(
          store.enqueueDocumentVersion(
            {
              content,
              documentId: "fixture-doc",
              externalId: input.externalId,
              namespace,
              provenance: null,
              source: "git",
              versionId: input.version.versionId,
            },
            sourceId,
            { requireRegisteredSource: true }
          ),
          SourceNotFoundError
        );
        assert.equal(await store.getSource(sourceId), null);
        assert.equal(await store.getJob(finished.job.jobId), null);
        assert.equal((await store.enqueueIngest(input)).duplicate, false);
        await persist();
        await store.publishDocumentVersion(input, 1);
        assert.equal((await search()).bm25.length, 1);
      } finally {
        await runtime.dispose();
      }
    });
  }
);
