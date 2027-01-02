import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";

import {
  backlogExternalId,
  runBacklogCli,
} from "../../server/backlog-client.ts";
import { createMemoryManifestStore } from "../../server/ingest/git-sync.ts";
import { createMemoryIngestStore } from "../../server/ingest/memory-store.ts";
import {
  createMemoryPipelineSink,
  createPipelineHandler,
} from "../../server/ingest/pipeline-worker.ts";
import type { BacklogItem } from "../../server/ingest/store.ts";
import { runWorkerCycle } from "../../server/ingest/worker.ts";
import { documentIdFor } from "../../src/git/sync.ts";
import {
  bearer,
  createHarness,
  createTestClock,
  makeIngestInput,
  makeWorkerConfig,
  noopLogger,
} from "./helpers.ts";

const rig = () => {
  const clock = createTestClock();
  const store = createMemoryIngestStore({ maxAttempts: 2, now: clock.now });
  const { app } = createHarness({ store });
  const sink = createMemoryPipelineSink();
  const submit = async (
    content: string,
    overrides: Record<string, unknown> = {}
  ) => {
    const response = await app.request("/v1/backlog", {
      body: JSON.stringify({
        content,
        externalId: "notes/idea.md",
        sourceId: "agent-drop",
        ...overrides,
      }),
      headers: bearer(),
      method: "POST",
    });
    return {
      body: (await response.json()) as { jobId: string },
      status: response.status,
    };
  };
  const drain = (
    handler = createPipelineHandler({
      manifests: createMemoryManifestStore(),
      sink,
      store,
    })
  ) =>
    runWorkerCycle({
      config: makeWorkerConfig(),
      handler,
      logger: noopLogger,
      store,
    });
  const list = async (query = ""): Promise<BacklogItem[]> => {
    const response = await app.request(`/v1/backlog${query}`, {
      headers: bearer(),
    });
    assert.equal(response.status, 200);
    return ((await response.json()) as { items: BacklogItem[] }).items;
  };
  const contents = () => [...sink.documents.values()].map((d) => d.content);
  return { app, clock, contents, drain, list, sink, store, submit };
};

it("exports only actionable backlog depth and drain timestamps", async () => {
  const { app, clock, store, submit } = rig();
  const read = async () => {
    const response = await app.request("/metrics");
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get("content-type"),
      "text/plain; version=0.0.4; charset=utf-8"
    );
    return (await response.text())
      .trim()
      .split("\n")
      .filter((line) => !line.startsWith("#"));
  };
  const samples = (depth: number, oldest: number, latest: number) => [
    `knowledge_backlog_depth ${depth}`,
    `knowledge_backlog_oldest_outstanding_timestamp_seconds ${oldest}`,
    `knowledge_backlog_last_success_timestamp_seconds ${latest}`,
  ];
  try {
    assert.deepEqual(await read(), samples(0, 0, 0));
    await submit("excluded dead");
    const [failed] = await store.claim({ limit: 1, workerId: "worker" });
    assert.ok(failed);
    assert.equal(
      await store.fail("worker", failed.jobId, "failed", 0),
      "retryable"
    );
    const [retried] = await store.claim({ limit: 1, workerId: "worker" });
    assert.ok(retried);
    assert.equal(
      await store.fail("worker", retried.jobId, "failed", 0),
      "dead"
    );
    const { body: succeeded } = await submit("completed");
    await submit("retryable");
    await submit("running");
    clock.advance(1500);
    const claimed = await store.claim({
      limit: 3,
      workerId: "worker",
    });
    assert.equal(claimed.length, 3);
    assert.equal(
      await store.complete("worker", succeeded.jobId, {
        chunksIngested: 1,
        documentsIngested: 1,
      }),
      true
    );
    const outstanding = claimed.find((job) => job.jobId !== succeeded.jobId);
    assert.ok(outstanding);
    const expectedOldest = clock.now().getTime() / 1000 - 1.5;
    const expectedLastSuccess = clock.now().getTime() / 1000;
    assert.equal(
      await store.fail("worker", outstanding.jobId, "retry", 60),
      "retryable"
    );
    clock.advance(1000);
    await submit("pending");
    await store.enqueueIngest(makeIngestInput());
    assert.deepEqual(await store.backlogMetrics(), {
      depth: 3,
      lastSuccessSeconds: expectedLastSuccess,
      oldestOutstandingSeconds: expectedOldest,
    });
    assert.deepEqual(
      await read(),
      samples(3, expectedOldest, expectedLastSuccess)
    );
  } finally {
    await app.dispose();
  }
});

it("returns a failed scrape rather than zero depth when storage fails", async () => {
  const { app } = createHarness({
    store: {
      ...createMemoryIngestStore(),
      backlogMetrics: () => Promise.reject(new Error("private DB details")),
    },
  });
  try {
    const response = await app.request("/metrics");
    assert.equal(response.status, 503);
    assert.equal(await response.text(), "backlog metrics unavailable\n");
  } finally {
    await app.dispose();
  }
});

it("queues into personal, drains, and does nothing for unchanged content", async () => {
  const { app, drain, list, sink, store, submit } = rig();
  try {
    const first = await submit("alpha");
    assert.equal(first.status, 202);
    assert.equal((await drain()).completed, 1);
    const again = await submit("alpha");
    assert.equal(again.status, 200);
    assert.equal(again.body.jobId, first.body.jobId);
    assert.equal((await drain()).claimed, 0);
    const [document] = sink.documents.values();
    assert.equal(document?.namespace, "personal");
    assert.equal(document.externalId, "agent-drop/notes/idea.md");
    assert.equal(document.source, "file");
    const items = await list();
    assert.equal(items.length, 1);
    assert.equal(items[0]?.status, "succeeded");
    assert.equal(items[0].externalId, "notes/idea.md");
    assert.equal(items[0].sourceId, "agent-drop");
    assert.ok(items[0].submittedAt);
    assert.equal((await store.getSource("agent-drop"))?.kind, "file");
  } finally {
    await app.dispose();
  }
});

it("never shares a document id with a Git path or URL item", async () => {
  const { app, drain, sink, submit } = rig();
  try {
    await submit("alpha");
    await drain();
    const [document] = sink.documents.values();
    assert.notEqual(
      document?.documentId,
      documentIdFor("personal", "agent-drop/notes/idea.md")
    );
    // URL ids are `doc_` digests of caller-chosen parts.
    assert.match(document?.documentId ?? "", /^backlog_[0-9a-f]{40}$/u);
  } finally {
    await app.dispose();
  }
});

it("returning to earlier content is a new version", async () => {
  const { app, contents, drain, list, submit } = rig();
  try {
    for (const content of ["alpha", "beta", "alpha"]) {
      assert.equal((await submit(content)).status, 202);
      await drain();
      assert.equal(contents().at(-1), content);
    }
    assert.equal((await list()).length, 3);
  } finally {
    await app.dispose();
  }
});

it("retries with backoff, lists the error, and resubmitting a dead item requeues it", async () => {
  const { app, clock, drain, list, submit } = rig();
  const failing = () => Promise.reject(new Error("embedder is down"));
  try {
    const first = await submit("alpha");
    await drain(failing);
    const [retrying] = await list("?status=retryable");
    assert.equal(retrying?.error, "embedder is down");
    assert.equal(retrying.attempts, 1);
    assert.equal((await drain(failing)).claimed, 0, "backoff holds the retry");
    clock.advance(120_000);
    await drain(failing);
    const [dead] = await list("?status=dead");
    assert.equal(dead?.jobId, first.body.jobId);
    assert.equal(dead.attempts, 2);
    const retry = await submit("alpha");
    assert.equal(retry.status, 202);
    assert.notEqual(retry.body.jobId, first.body.jobId);
    assert.equal((await drain()).completed, 1);
  } finally {
    await app.dispose();
  }
});

it("a retry never overwrites a newer submission", async () => {
  const { app, clock, contents, drain, submit } = rig();
  try {
    await submit("old");
    await drain(() => Promise.reject(new Error("transient")));
    await submit("new");
    await drain();
    clock.advance(120_000);
    assert.equal((await drain()).completed, 1);
    assert.deepEqual(contents(), ["new"]);
  } finally {
    await app.dispose();
  }
});

it("a source deleted while its job runs leaves no searchable document", async () => {
  const { app, drain, list, sink, store, submit } = rig();
  const deleting = {
    ...sink,
    processDocumentVersion: async (
      ...args: Parameters<typeof sink.processDocumentVersion>
    ) => {
      await store.deleteSource("agent-drop");
      return await sink.processDocumentVersion(...args);
    },
  };
  try {
    await submit("alpha");
    await drain(
      createPipelineHandler({
        manifests: createMemoryManifestStore(),
        sink: deleting,
        store,
      })
    );
    const [document] = sink.documents.values();
    assert.deepEqual(sink.tombstoned, [document?.documentId]);
    assert.deepEqual(await list(), []);
    assert.equal((await submit("alpha")).status, 202);
    assert.equal((await drain()).completed, 1);
    assert.equal(sink.tombstoned.length, 1);
  } finally {
    await app.dispose();
  }
});

it("pruning keeps personal items as the audit trail", async () => {
  const { app, clock, drain, list, store, submit } = rig();
  try {
    await submit("alpha");
    await submit("beta");
    await drain();
    clock.advance(30 * 86_400_000);
    assert.equal(await store.pruneFinished(14), 0);
    assert.equal((await list()).length, 2);
  } finally {
    await app.dispose();
  }
});

it("deleting a source removes its queued and retryable items", async () => {
  const { app, drain, list, store, submit } = rig();
  try {
    await submit("alpha");
    await drain(() => Promise.reject(new Error("transient")));
    await submit("beta", { externalId: "other.md" });
    await store.deleteSource("agent-drop");
    assert.deepEqual(await list(), []);
  } finally {
    await app.dispose();
  }
});

it("refuses anonymous, blank, and non-personal-source submissions", async () => {
  const { app, list, store, submit } = rig();
  try {
    assert.equal((await app.request("/v1/backlog")).status, 401);
    assert.equal(
      (await app.request("/v1/backlog", { method: "POST" })).status,
      401
    );
    assert.equal((await submit("x", { externalId: "  " })).status, 422);
    assert.equal((await submit("")).status, 422);
    assert.equal((await submit("x".repeat(1_048_577))).status, 422);
    await store.enqueueDocumentVersion(
      {
        content: "docs",
        documentId: "doc-docs",
        externalId: "README.md",
        namespace: "homelab-docs",
        provenance: null,
        source: "git",
        versionId: "v1",
      },
      "homelab-docs"
    );
    assert.equal((await submit("x", { sourceId: "homelab-docs" })).status, 422);
    assert.deepEqual(await list(), []);
  } finally {
    await app.dispose();
  }
});

it("the CLI queues the same rows as the HTTP path", async () => {
  const { app, list, submit } = rig();
  const directory = await mkdtemp(path.join(tmpdir(), "backlog-"));
  const lines: string[] = [];
  const io = {
    fetch: (async (url: string, init?: RequestInit) =>
      await app.request(url, init)) as typeof fetch,
    print: (line: string) => {
      lines.push(line);
    },
  };
  const env = {
    KNOWLEDGE_INGEST_BASE_URL: "http://ingest.test/",
    KNOWLEDGE_INGEST_TOKEN: bearer()["authorization"]?.slice("Bearer ".length),
  };
  try {
    const file = path.join(directory, "clip.md");
    await writeFile(file, "saved article");
    await submit("agent note");
    assert.equal(
      await runBacklogCli(["add", "--source", "manual", file], env, io),
      0
    );
    const [manual, agent] = await list();
    assert.deepEqual(Object.keys(manual ?? {}), Object.keys(agent ?? {}));
    assert.equal(manual?.sourceId, "manual");
    assert.equal(manual.externalId, "clip.md");
    assert.equal(manual.status, "pending");
    assert.equal(await runBacklogCli(["list"], env, io), 0);
    assert.match(lines.at(-1) ?? "", /clip\.md/u);
    assert.equal(
      await runBacklogCli(
        ["add", "--source", "manual", path.join(directory, "missing"), file],
        env,
        io
      ),
      1
    );
    assert.equal(await runBacklogCli(["add", file], env, io), 1);
    assert.equal(backlogExternalId("./saved/a.md"), "saved/a.md");
    assert.equal(backlogExternalId("../a.md"), "a.md");
    assert.equal(
      backlogExternalId(path.join(process.cwd(), "work", "n.md")),
      path.join("work", "n.md")
    );
    assert.equal(backlogExternalId("..drafts/n.md"), "..drafts/n.md");
    assert.equal(
      await runBacklogCli(["add", "--source", "manual", file, file], env, io),
      1
    );
    assert.match(lines.at(-1) ?? "", /would both be "clip\.md"/u);
  } finally {
    await rm(directory, { force: true, recursive: true });
    await app.dispose();
  }
});
