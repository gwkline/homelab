import assert from "node:assert/strict";
import { test } from "node:test";

import {
  IngestStoreDecodeError,
  PgIngestStore,
} from "../../server/ingest/pg-store.ts";
import type { QueueDbClient } from "../../server/ingest/pg-store.ts";
import {
  ACTIVE_SYNC_JOB_SQL,
  CLAIM_SQL,
  COMPLETE_SQL,
  ENQUEUE_JOB_SQL,
  FAIL_SQL,
  HEARTBEAT_SQL,
  PING_SQL,
  PRUNE_FINISHED_SQL,
  PUBLISH_DOCUMENT_SQL,
  RECOVER_STALE_SQL,
  SOURCE_BY_ID_SQL,
  SOURCE_INSERT_IF_MISSING_SQL,
  SOURCE_UPSERT_SQL,
  STALE_RECOVERY_MESSAGE,
  deriveDocumentVersionKey,
  deriveIngestIdempotencyKey,
  documentIdFor,
  documentVersionJobId,
} from "../../server/ingest/queue.ts";
import {
  SourceNotFoundError,
  StoreUnavailableError,
} from "../../server/ingest/store.ts";
import { makeIngestInput } from "./helpers.ts";

interface Call {
  params: unknown[];
  text: string;
}

type Answer = { rows: Record<string, unknown>[] } | Error;

const fakeClient = (respond: (text: string, params: unknown[]) => Answer) => {
  const calls: Call[] = [];
  const client: QueueDbClient = {
    query: (text, params = []) => {
      calls.push({ params, text });
      const answer = respond(text, params);
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer);
    },
  };
  return { calls, client };
};

const documentPayload = (overrides: Record<string, unknown> = {}) => {
  const input = makeIngestInput();
  return {
    contentHash: input.contentHash,
    externalId: input.externalId,
    namespace: input.namespace,
    provenance: {
      ingestedAt: input.provenance.ingestedAt,
      ingestionEventId: "evt-1",
    },
    source: input.source,
    tags: input.tags,
    title: input.title,
    version: input.version,
    ...overrides,
  };
};

const documentJob = (overrides: Record<string, unknown> = {}) => ({
  kind: "document",
  document: documentPayload(),
  ...overrides,
});

const jobRow = (overrides: Record<string, unknown> = {}) => ({
  attempts: 0,
  enqueued_at: new Date("2026-09-14T00:00:00.000Z"),
  error: null,
  finished_at: null,
  id: "job-1",
  idempotency_key: "key-1",
  kind: "document",
  max_attempts: 5,
  namespace: "homelab-docs",
  payload: documentJob(),
  priority: 0,
  result: null,
  source_id: "homelab-docs",
  started_at: null,
  status: "pending",
  ...overrides,
});

const sourceRow = (overrides: Record<string, unknown> = {}) => ({
  kind: "github",
  namespace: "homelab-docs",
  path: "docs/runbook.md",
  ref: "main",
  repo: "gwkline/homelab",
  source_id: "homelab-docs",
  url: "https://github.com/gwkline/homelab",
  ...overrides,
});

test("ping runs the readiness statement and maps a driver failure to StoreUnavailableError", async () => {
  const ok = fakeClient(() => ({ rows: [{ ok: 1 }] }));
  await new PgIngestStore(ok.client).ping();
  assert.equal(ok.calls.length, 1);
  assert.equal(ok.calls[0]?.text, PING_SQL);

  const down = fakeClient(() => new Error("connection refused"));
  await assert.rejects(
    new PgIngestStore(down.client).ping(),
    (error: unknown) =>
      error instanceof StoreUnavailableError &&
      error.message.includes("connection refused")
  );
});

test("enqueueIngest upserts the source then enqueues one derived document job", async () => {
  const { calls, client } = fakeClient((text) => {
    if (text === SOURCE_UPSERT_SQL) {
      return { rows: [] };
    }
    if (text === ENQUEUE_JOB_SQL) {
      return { rows: [jobRow({ id: "job-fresh" })] };
    }
    return { rows: [] };
  });
  const input = makeIngestInput();
  const result = await new PgIngestStore(client).enqueueIngest(input);

  assert.equal(result.duplicate, false);
  assert.equal(result.job.jobId, "job-fresh");
  assert.equal(result.job.provenance?.ingestionEventId, "evt-1");
  assert.deepEqual(
    calls.map((call) => call.text),
    [SOURCE_UPSERT_SQL, ENQUEUE_JOB_SQL]
  );
  assert.equal(calls[1]?.params[2], deriveIngestIdempotencyKey(input));
  assert.equal(calls[1]?.params[3], input.source.sourceId);
  assert.equal(calls[1]?.params[4], input.namespace);
});

test("enqueueIngest reports a duplicate when the idempotency key already won", async () => {
  const { client } = fakeClient((text) =>
    text === ENQUEUE_JOB_SQL
      ? { rows: [jobRow({ duplicate: true })] }
      : { rows: [] }
  );
  const result = await new PgIngestStore(client).enqueueIngest(
    makeIngestInput()
  );
  assert.equal(result.duplicate, true);
});

test("enqueueSourceSync refuses an unknown source with SourceNotFoundError", async () => {
  const { client } = fakeClient(() => ({ rows: [] }));
  await assert.rejects(
    new PgIngestStore(client).enqueueSourceSync("missing"),
    (error: unknown) => error instanceof SourceNotFoundError
  );
});

test("enqueueSourceSync returns the active sync job as a duplicate", async () => {
  const { calls, client } = fakeClient((text) => {
    if (text === SOURCE_BY_ID_SQL) {
      return { rows: [sourceRow()] };
    }
    if (text === ACTIVE_SYNC_JOB_SQL) {
      return {
        rows: [
          jobRow({
            id: "sync-active",
            kind: "source_sync",
            payload: { kind: "source_sync", sync: { source: sourceRow() } },
          }),
        ],
      };
    }
    return { rows: [] };
  });
  const result = await new PgIngestStore(client).enqueueSourceSync(
    "homelab-docs"
  );
  assert.equal(result.duplicate, true);
  assert.equal(result.job.jobId, "sync-active");
  assert.equal(result.job.provenance, null);
  assert.equal(
    calls.some((call) => call.text === ENQUEUE_JOB_SQL),
    false,
    "an active sync suppresses a new enqueue"
  );
});

test("enqueueSourceSync enqueues a fresh sync with the source namespace", async () => {
  const { calls, client } = fakeClient((text) => {
    if (text === SOURCE_BY_ID_SQL) {
      return { rows: [sourceRow()] };
    }
    if (text === ACTIVE_SYNC_JOB_SQL) {
      return { rows: [] };
    }
    if (text === ENQUEUE_JOB_SQL) {
      return {
        rows: [
          jobRow({
            id: "sync-new",
            kind: "source_sync",
            payload: { kind: "source_sync", sync: { source: sourceRow() } },
          }),
        ],
      };
    }
    return { rows: [] };
  });
  const result = await new PgIngestStore(client).enqueueSourceSync(
    "homelab-docs"
  );
  assert.equal(result.duplicate, false);
  const enqueue = calls.find((call) => call.text === ENQUEUE_JOB_SQL);
  assert.equal(enqueue?.params[4], "homelab-docs");
});

test("enqueueDocumentVersion registers a minimal source and reuses the deterministic job id", async () => {
  const payload = {
    content: "# Runbook\n",
    documentId: "doc-1",
    externalId: "docs/runbook.md",
    namespace: "homelab-docs",
    provenance: { ref: "main" },
    source: "git",
    versionId: "v1",
  };
  const { calls, client } = fakeClient((text) => {
    if (text === ENQUEUE_JOB_SQL) {
      return {
        rows: [
          jobRow({
            id: documentVersionJobId(payload),
            kind: "document-version",
            payload: { documentVersion: payload, kind: "document-version" },
          }),
        ],
      };
    }
    return { rows: [] };
  });
  const result = await new PgIngestStore(client).enqueueDocumentVersion(
    payload,
    "homelab-docs"
  );
  assert.equal(result.job.jobId, documentVersionJobId(payload));
  assert.equal(result.job.provenance, null);
  assert.deepEqual(
    calls.map((call) => call.text),
    [SOURCE_INSERT_IF_MISSING_SQL, ENQUEUE_JOB_SQL]
  );
  const [insert, enqueue] = calls;
  assert.equal(insert?.params[1], "github");
  assert.equal(insert?.params[4], "main");
  assert.equal(enqueue?.params[2], deriveDocumentVersionKey(payload));
});

test("getJob maps a row and is null when absent", async () => {
  const present = fakeClient(() => ({ rows: [jobRow({ id: "job-9" })] }));
  const job = await new PgIngestStore(present.client).getJob("job-9");
  assert.equal(job?.jobId, "job-9");
  assert.equal(job?.chunksIngested, null);

  const absent = fakeClient(() => ({ rows: [] }));
  assert.equal(await new PgIngestStore(absent.client).getJob("missing"), null);
});

test("getJob reads result counts and timestamps as ISO strings", async () => {
  const { client } = fakeClient(() => ({
    rows: [
      jobRow({
        finished_at: new Date("2026-09-14T01:02:03.000Z"),
        result: { chunksIngested: 4, documentsIngested: 1 },
        started_at: "2026-09-14T01:00:00Z",
        status: "succeeded",
      }),
    ],
  }));
  const job = await new PgIngestStore(client).getJob("job-1");
  assert.equal(job?.chunksIngested, 4);
  assert.equal(job?.documentsIngested, 1);
  assert.equal(job?.startedAt, "2026-09-14T01:00:00Z");
  assert.equal(job?.finishedAt, "2026-09-14T01:02:03.000Z");
});

test("getSource maps identity columns and is null when unknown", async () => {
  const present = fakeClient(() => ({ rows: [sourceRow()] }));
  const source = await new PgIngestStore(present.client).getSource(
    "homelab-docs"
  );
  assert.deepEqual(source, {
    kind: "github",
    namespace: "homelab-docs",
    path: "docs/runbook.md",
    ref: "main",
    repo: "gwkline/homelab",
    sourceId: "homelab-docs",
    url: "https://github.com/gwkline/homelab",
  });

  const absent = fakeClient(() => ({ rows: [] }));
  assert.equal(
    await new PgIngestStore(absent.client).getSource("missing"),
    null
  );
});

test("listSources maps counts, the active job, last error and last sync", async () => {
  const { client } = fakeClient(() => ({
    rows: [
      {
        ...sourceRow(),
        chunk_count: "7",
        current_job: {
          jobId: "job-running",
          startedAt: "2026-09-14T00:00:00Z",
          status: "running",
        },
        document_count: 3,
        last_error: { at: "2026-09-13T00:00:00Z", message: "boom" },
        last_sync_at: "2026-09-12T00:00:00Z",
      },
    ],
  }));
  const [source] = await new PgIngestStore(client).listSources();
  assert.equal(source?.chunkCount, 7);
  assert.equal(source?.documentCount, 3);
  assert.deepEqual(source?.currentJob, {
    jobId: "job-running",
    startedAt: "2026-09-14T00:00:00Z",
    status: "running",
  });
  assert.deepEqual(source?.lastError, {
    at: "2026-09-13T00:00:00Z",
    message: "boom",
  });
  assert.equal(source?.lastSyncAt, "2026-09-12T00:00:00Z");
});

test("pruneFinished and recoverStale return the number of affected rows", async () => {
  const pruned = fakeClient((text) =>
    text === PRUNE_FINISHED_SQL
      ? { rows: [{ id: "a" }, { id: "b" }] }
      : { rows: [] }
  );
  assert.equal(await new PgIngestStore(pruned.client).pruneFinished(14), 2);
  assert.deepEqual(pruned.calls[0]?.params, [14]);

  const recovered = fakeClient((text) =>
    text === RECOVER_STALE_SQL ? { rows: [{ id: "a" }] } : { rows: [] }
  );
  assert.equal(await new PgIngestStore(recovered.client).recoverStale(60), 1);
  assert.deepEqual(recovered.calls[0]?.params, [60, STALE_RECOVERY_MESSAGE]);
});

test("claim decodes each claimed payload and keeps the attempt number", async () => {
  const row = {
    attempts: 2,
    id: "job-claimed",
    kind: "document",
    max_attempts: 5,
    namespace: "homelab-docs",
    payload: documentJob(),
    source_id: "homelab-docs",
    started_at: new Date("2026-09-14T00:00:00.000Z"),
  };
  const { calls, client } = fakeClient((text) =>
    text === CLAIM_SQL ? { rows: [row] } : { rows: [] }
  );
  const [claimed] = await new PgIngestStore(client).claim({
    limit: 2,
    workerId: "w1",
  });
  assert.equal(claimed?.jobId, "job-claimed");
  assert.equal(claimed?.attempts, 2);
  assert.equal(claimed?.payload.kind, "document");
  assert.deepEqual(calls[0]?.params, ["w1", 2]);
});

test("heartbeat skips the query for an empty claim list", async () => {
  const { calls, client } = fakeClient(() => ({ rows: [] }));
  await new PgIngestStore(client).heartbeat("w1", []);
  assert.equal(calls.length, 0);
});

test("heartbeat renews a non-empty claim list", async () => {
  const { calls, client } = fakeClient(() => ({ rows: [] }));
  await new PgIngestStore(client).heartbeat("w1", ["job-1", "job-2"]);
  assert.equal(calls[0]?.text, HEARTBEAT_SQL);
  assert.deepEqual(calls[0]?.params, [["job-1", "job-2"], "w1"]);
});

test("complete reports whether the guarded update matched a row", async () => {
  const hit = fakeClient((text) =>
    text === COMPLETE_SQL ? { rows: [{ id: "job-1" }] } : { rows: [] }
  );
  assert.equal(
    await new PgIngestStore(hit.client).complete("w1", "job-1", {
      chunksIngested: 3,
      documentsIngested: 1,
    }),
    true
  );
  assert.deepEqual(hit.calls[0]?.params[0], "job-1");
  assert.deepEqual(hit.calls[0]?.params[2], "w1");

  const miss = fakeClient(() => ({ rows: [] }));
  assert.equal(
    await new PgIngestStore(miss.client).complete("w1", "job-1", {
      chunksIngested: 0,
      documentsIngested: 0,
    }),
    false
  );
});

test("fail returns the new state or null when the claim was lost", async () => {
  const retry = fakeClient((text) =>
    text === FAIL_SQL ? { rows: [{ status: "retryable" }] } : { rows: [] }
  );
  assert.equal(
    await new PgIngestStore(retry.client).fail("w1", "job-1", "boom", 5),
    "retryable"
  );
  assert.deepEqual(retry.calls[0]?.params, ["job-1", "boom", 5, "w1"]);

  const lost = fakeClient(() => ({ rows: [] }));
  assert.equal(
    await new PgIngestStore(lost.client).fail("w1", "job-1", "boom", 5),
    null
  );
});

test("publishDocumentVersion keys the insert on the deterministic document id", async () => {
  const payload = documentPayload();
  const { calls, client } = fakeClient((text) =>
    text === PUBLISH_DOCUMENT_SQL
      ? { rows: [{ document_id: "doc-1" }] }
      : { rows: [] }
  );
  assert.equal(
    await new PgIngestStore(client).publishDocumentVersion(payload, 4),
    true
  );
  const params = calls[0]?.params ?? [];
  assert.equal(
    params[0],
    documentIdFor(
      payload.namespace,
      payload.source.sourceId,
      payload.externalId,
      payload.version.versionId
    )
  );
  assert.equal(params[8], 4);

  const duplicate = fakeClient((text) =>
    text === PUBLISH_DOCUMENT_SQL ? { rows: [] } : { rows: [] }
  );
  assert.equal(
    await new PgIngestStore(duplicate.client).publishDocumentVersion(
      payload,
      4
    ),
    false
  );
});

test("an input outside the contract is a typed input decode error", async () => {
  const { calls, client } = fakeClient(() => ({ rows: [] }));
  const bad = {
    ...makeIngestInput(),
    source: { ...makeIngestInput().source, kind: "carrier-pigeon" },
  } as unknown as Parameters<PgIngestStore["enqueueIngest"]>[0];
  await assert.rejects(
    new PgIngestStore(client).enqueueIngest(bad),
    (error: unknown) =>
      error instanceof IngestStoreDecodeError && error.boundary === "input"
  );
  assert.equal(calls.length, 0, "nothing reaches the database");
});

test("an unreadable job row is a typed row decode error, not a TypeError", async () => {
  const { client } = fakeClient(() => ({
    rows: [jobRow({ status: "teleported" })],
  }));
  await assert.rejects(
    new PgIngestStore(client).getJob("job-1"),
    (error: unknown) =>
      error instanceof IngestStoreDecodeError &&
      error.boundary === "row" &&
      error.context.includes("job-1")
  );
});

test("a document row whose payload is not a document job is a row decode error", async () => {
  const { client } = fakeClient(() => ({
    rows: [jobRow({ payload: { kind: "document" } })],
  }));
  await assert.rejects(
    new PgIngestStore(client).getJob("job-1"),
    (error: unknown) => error instanceof IngestStoreDecodeError
  );
});

test("a claimed row with an unknown payload kind is a row decode error", async () => {
  const { client } = fakeClient((text) =>
    text === CLAIM_SQL
      ? {
          rows: [
            {
              attempts: 1,
              id: "job-1",
              kind: "document",
              max_attempts: 5,
              namespace: "homelab-docs",
              payload: { kind: "mystery" },
              source_id: "homelab-docs",
              started_at: new Date("2026-09-14T00:00:00.000Z"),
            },
          ],
        }
      : { rows: [] }
  );
  await assert.rejects(
    new PgIngestStore(client).claim({ limit: 1, workerId: "w1" }),
    (error: unknown) =>
      error instanceof IngestStoreDecodeError && error.boundary === "row"
  );
});

test("an unreadable source list nested value is a row decode error", async () => {
  const { client } = fakeClient(() => ({
    rows: [
      {
        ...sourceRow(),
        chunk_count: 0,
        current_job: { status: 1 },
        document_count: 0,
        last_error: null,
        last_sync_at: null,
      },
    ],
  }));
  await assert.rejects(
    new PgIngestStore(client).listSources(),
    (error: unknown) => error instanceof IngestStoreDecodeError
  );
});

test("a non-positive max-attempts option fails before any insert", async () => {
  const { calls, client } = fakeClient(() => ({ rows: [] }));
  await assert.rejects(
    new PgIngestStore(client, { defaultMaxAttempts: 0 }).enqueueIngest(
      makeIngestInput()
    ),
    (error: unknown) =>
      error instanceof IngestStoreDecodeError && error.boundary === "input"
  );
  assert.equal(
    calls.some((call) => call.text === ENQUEUE_JOB_SQL),
    false
  );
});

test("a rejected driver query is a StoreUnavailableError", async () => {
  const { client } = fakeClient(() => new Error("socket closed"));
  await assert.rejects(
    new PgIngestStore(client).claim({ limit: 1, workerId: "w1" }),
    (error: unknown) =>
      error instanceof StoreUnavailableError &&
      error.message.includes("socket closed")
  );
});
