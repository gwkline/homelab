import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { it } from "@effect/vitest";
import { KnowledgeSearchResponse } from "@homelab/domain/knowledge";
import { Effect, Schema } from "effect";

import { createMemoryManifestStore } from "../../server/ingest/git-sync.ts";
import { PgKnowledgeSink } from "../../server/ingest/knowledge-sink.ts";
import { PgIngestStore } from "../../server/ingest/pg-store.ts";
import { createPipelineHandler } from "../../server/ingest/pipeline-worker.ts";
import { runWorkerCycle } from "../../server/ingest/worker.ts";
import { sqlQuery } from "../../server/postgres.ts";
import { createApp } from "../../server/retrieval/app.ts";
import { baseConfig } from "../../server/retrieval/config.ts";
import { PgRetrievalStore } from "../../server/retrieval/pg-store.ts";
import { resolveEmbeddingWorkerConfig } from "../../src/embed/engine.ts";
import { createFakeEmbeddingProvider } from "../../src/embed/providers.ts";
import { canonicalSourceUrl, documentIdFor } from "../../src/git/sync.ts";
import { buildIngestJob } from "../../src/git/versions.ts";
import { makeWorkerConfig, noopLogger } from "../ingest/helpers.ts";
import { makeTestSql, migrateDatabase } from "../live-fixtures.ts";
import { hasLiveDb, withFreshDatabase } from "./live-db.ts";

it.skipIf(!hasLiveDb)(
  "Git ingest yields a commit-pinned GitHub link accepted by Console",
  { timeout: 120_000 },
  async () => {
    await withFreshDatabase(async (databaseUrl) => {
      await migrateDatabase(databaseUrl);
      const runtime = await makeTestSql(databaseUrl);
      try {
        const namespace = "commit-citation";
        const commit = "abcd1234".repeat(5);
        const path = "docs/Postgres runbook.md";
        const sourceId = "gwkline/homelab";
        const repositoryUrl = `https://github.com/${sourceId}`;
        const text = "# Runbook\n\nRestart the postgres primary.";
        const url = await Effect.runPromise(
          canonicalSourceUrl(repositoryUrl, commit, path)
        );
        const job = await Effect.runPromise(
          buildIngestJob({
            blobHash: "b".repeat(40),
            commitSha: commit,
            contentHash: createHash("sha256").update(text).digest("hex"),
            contentKind: "markdown",
            documentId: documentIdFor(namespace, path),
            externalId: path,
            firstCommitSha: commit,
            language: "markdown",
            lineRange: { end: 3, start: 1 },
            namespace,
            path,
            previousBlobHash: null,
            previousContentHash: null,
            ref: "main",
            renamedFrom: null,
            repositoryUrl,
            source: "git",
            text,
            title: "Postgres runbook.md",
            url,
            version: 1,
          })
        );
        const provider = await Effect.runPromise(createFakeEmbeddingProvider());
        const config = await Effect.runPromise(
          resolveEmbeddingWorkerConfig({ provider })
        );
        const query = sqlQuery(runtime);
        const store = new PgIngestStore(query);
        await store.enqueueDocumentVersion(job.payload, "test-repo");
        const cycle = await runWorkerCycle({
          config: makeWorkerConfig(),
          handler: createPipelineHandler({
            manifests: createMemoryManifestStore(),
            sink: new PgKnowledgeSink(runtime, { config }),
            store,
          }),
          logger: noopLogger,
          store,
        });
        assert.equal(cycle.completed, 1);

        const token = "test-git-commit-citation-0123456789";
        const app = createApp({
          config: baseConfig(token, { defaultNamespace: namespace }),
          logger: noopLogger,
          store: new PgRetrievalStore(query, { provider }),
        });
        const res = await app.request("/v1/search", {
          body: JSON.stringify({
            filters: { sourceIds: [sourceId] },
            query: "postgres",
            topK: 1,
          }),
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          method: "POST",
        });
        assert.equal(res.status, 200);
        const { results } = Schema.decodeUnknownSync(KnowledgeSearchResponse)(
          await res.json()
        );
        const [hit] = results;
        assert.ok(hit);
        assert.equal(hit.version.commit, commit);
        const expectedUrl = `${repositoryUrl}/blob/${commit}/docs/Postgres%20runbook.md`;
        assert.deepEqual(hit.source, {
          kind: "github",
          path,
          sourceId,
          url: expectedUrl,
        });
      } finally {
        await runtime.dispose();
      }
    });
  }
);
