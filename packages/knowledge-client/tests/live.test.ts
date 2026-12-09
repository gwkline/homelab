import { it } from "@effect/vitest";
import { KnowledgeClient } from "@homelab/knowledge-client/knowledge-client";
import { Effect } from "effect";
import { assert } from "vitest";

import { startFakeKnowledge } from "./fake-server.ts";
import { queuedJob, sourceList, sources, succeededJob } from "./sample-data.ts";
import { firstKnowledgeError, session, TOKEN } from "./session.ts";

it.live(
  "sources view exposes repository/ref, namespace, sync health, job, counts, last error",
  () =>
    Effect.gen(function* () {
      const api = yield* startFakeKnowledge([
        { body: sourceList, method: "GET", status: 200, url: "/v1/sources" },
      ]);
      const client = yield* Effect.provide(KnowledgeClient, session(api));
      const list = yield* client.listSources;

      assert.equal(list.length, 2);
      const [a, b] = list;
      assert.equal(a?.sourceId, "homelab-docs");
      assert.equal(a?.repo, "gwkline/homelab");
      assert.equal(a?.ref, "main");
      assert.equal(a?.namespace, "homelab-docs");
      assert.equal(a?.documentCount, 12);
      assert.equal(a?.chunkCount, 340);
      assert.ok(a?.lastSyncAt !== null, "last successful sync is exposed");
      assert.equal(a?.currentJob, null);
      assert.equal(a?.lastError, null);
      assert.equal(b?.currentJob?.status, "running", "current job is exposed");
      assert.equal(b?.lastError?.message, "fetch ECONNRESET");

      assert.equal(api.calls[0]?.authorization, `Bearer ${TOKEN}`);
      assert.equal(api.calls[0]?.url, "/v1/sources");
      assert.equal(sources.length, list.length);
    })
);

it.live("operators trigger a sync and observe durable job progress", () =>
  Effect.gen(function* () {
    const api = yield* startFakeKnowledge([
      {
        body: queuedJob,
        method: "POST",
        status: 202,
        url: "/v1/sources/homelab-docs/sync",
      },
      {
        body: succeededJob,
        method: "GET",
        status: 200,
        url: "/v1/sync-jobs/sync-job-1",
      },
    ]);
    const client = yield* Effect.provide(KnowledgeClient, session(api));

    const sync = yield* client.triggerSync("homelab-docs");
    assert.equal(sync.sourceId, "homelab-docs");
    assert.equal(sync.status, "pending");
    assert.equal(sync.jobId, "sync-job-1");

    const progress = yield* client.syncJob(sync.jobId);
    assert.equal(progress.status, "succeeded");
    assert.equal(progress.documentsIngested, 3);
    assert.equal(progress.chunksIngested, 41);

    assert.equal(api.calls[0]?.method, "POST");
    assert.equal(api.calls[0]?.url, "/v1/sources/homelab-docs/sync");
    assert.equal(api.calls[1]?.method, "GET");
    assert.equal(api.calls[1]?.url, "/v1/sync-jobs/sync-job-1");
  })
);

it.live("an unconfigured client answers a config error per call", () =>
  Effect.gen(function* () {
    const api = yield* startFakeKnowledge([]);
    const client = yield* Effect.provide(
      KnowledgeClient,
      session(api, { configured: false })
    );
    const error = yield* firstKnowledgeError(client.listSources);
    assert.equal(error.kind, "config");
    assert.equal(error.status, 0);
    assert.equal(api.calls.length, 0);
  })
);

it.live("an upstream refusal stays an http error with its status", () =>
  Effect.gen(function* () {
    const api = yield* startFakeKnowledge([
      {
        body: {
          error: { code: "not_found", message: "unknown source", runId: null },
        },
        method: "POST",
        status: 404,
        url: "/v1/sources/unknown/sync",
      },
    ]);
    const client = yield* Effect.provide(KnowledgeClient, session(api));
    const error = yield* firstKnowledgeError(client.triggerSync("unknown"));
    assert.equal(error.kind, "http");
    assert.equal(error.status, 404);
  })
);

it.live("a slow answer is a timeout, not a decode failure", () =>
  Effect.gen(function* () {
    const api = yield* startFakeKnowledge([
      {
        body: sourceList,
        delayMs: 400,
        method: "GET",
        status: 200,
        url: "/v1/sources",
      },
    ]);
    const client = yield* Effect.provide(
      KnowledgeClient,
      session(api, { timeoutMs: 100 })
    );
    const error = yield* firstKnowledgeError(client.listSources);
    assert.equal(error.kind, "timeout");
    assert.include(error.message, "timed out");
  })
);

it.live("a malformed answer is a decode error and only that", () =>
  Effect.gen(function* () {
    const api = yield* startFakeKnowledge([
      {
        body: { resources: [] },
        method: "GET",
        status: 200,
        url: "/v1/sources",
      },
    ]);
    const client = yield* Effect.provide(KnowledgeClient, session(api));
    const error = yield* firstKnowledgeError(client.listSources);
    assert.equal(error.kind, "decode");
  })
);

it.live("a source missing a reading is a decode error, not a zero", () =>
  Effect.gen(function* () {
    const api = yield* startFakeKnowledge([
      {
        body: { sources: [{ sourceId: "homelab-docs" }] },
        method: "GET",
        status: 200,
        url: "/v1/sources",
      },
    ]);
    const client = yield* Effect.provide(KnowledgeClient, session(api));
    const error = yield* firstKnowledgeError(client.listSources);
    assert.equal(error.kind, "decode");
  })
);
