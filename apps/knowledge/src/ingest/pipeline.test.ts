import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { fakeLayer, fakePostgres } from "@homelab/pg/fake";
import type { FakeAnswer, FakePostgres, FakeResponder } from "@homelab/pg/fake";
import { Effect } from "effect";

import { createMemoryManifestStore } from "../../server/ingest/git-sync.ts";
import { createMemoryIngestStore } from "../../server/ingest/memory-store.ts";
import type {
  PipelineDeps,
  PipelineDocument,
  PipelineSink,
} from "../../server/ingest/pipeline-worker.ts";
import {
  createPipelineHandler,
  DEFAULT_FETCH_TIMEOUT_MS,
  DEFAULT_MAX_CONTENT_BYTES,
  parseDocumentVersionPayload,
  sha256Hex,
} from "../../server/ingest/pipeline-worker.ts";
import type {
  IngestRequestInput,
  IngestStore,
} from "../../server/ingest/store.ts";
import { runWorkerCycle } from "../../server/ingest/worker.ts";
import type { WorkerDeps } from "../../server/ingest/worker.ts";
import {
  makeIngestInput,
  makeWorkerConfig,
  noopLogger,
} from "../../tests/ingest/helpers.ts";
import { sha256Hex as sha256Content } from "../chunk/index.ts";
import { resolveEmbeddingWorkerConfig } from "../embed/engine.ts";
import type { EmbeddingWorkerConfig } from "../embed/engine.ts";
import {
  createFakeEmbeddingProvider,
  DEFAULT_EMBEDDING_DIMENSIONS,
  embeddingProviderError,
} from "../embed/providers.ts";
import type { EmbeddingProvider } from "../embed/providers.ts";
import type {
  GitSourceConfig,
  GitSourceDocument,
  GitSourceStore,
  GitSyncReport,
} from "../git/sync.ts";
import { buildIngestJob } from "../git/versions.ts";
import {
  buildChunkUpsertQuery,
  buildDocumentCurrentVersionQuery,
  buildDocumentVersionIdQuery,
  buildSupersedeChunksQuery,
  IngestError,
  processDocumentVersion,
} from "../ingest/index.ts";
import type { IngestLogEntry } from "../ingest/index.ts";

/** Recording sink: what the pipeline would persist, without a database. */
const fakeSink = (
  chunks = 3
): PipelineSink & { calls: PipelineDocument[]; tombstoned: string[] } => {
  const calls: PipelineDocument[] = [];
  const tombstoned: string[] = [];
  return {
    calls,
    processDocumentVersion: (doc) => {
      calls.push(doc);
      return Promise.resolve({ chunks, status: "ok" });
    },
    tombstoneDocument: (documentId) => {
      tombstoned.push(documentId);
      return Promise.resolve();
    },
    tombstoned,
  };
};

interface Rig {
  deps: (overrides?: {
    fetchImpl?: typeof fetch;
    gitReadBlob?: PipelineDeps["gitReadBlob"];
    gitSync?: (
      store: GitSourceStore,
      config: GitSourceConfig
    ) => Promise<GitSyncReport>;
  }) => WorkerDeps;
  manifests: ReturnType<typeof createMemoryManifestStore>;
  sink: PipelineSink & { calls: PipelineDocument[]; tombstoned: string[] };
  store: IngestStore;
}

const rig = (chunks = 3): Rig => {
  const store = createMemoryIngestStore({ maxAttempts: 2 });
  const manifests = createMemoryManifestStore();
  const sink = fakeSink(chunks);
  const deps = (
    overrides: {
      fetchImpl?: typeof fetch;
      gitReadBlob?: PipelineDeps["gitReadBlob"];
      gitSync?: (
        store: GitSourceStore,
        config: GitSourceConfig
      ) => Promise<GitSyncReport>;
    } = {}
  ): WorkerDeps => ({
    config: makeWorkerConfig(),
    handler: createPipelineHandler({
      config: {
        fetchTimeoutMs: DEFAULT_FETCH_TIMEOUT_MS,
        maxContentBytes: DEFAULT_MAX_CONTENT_BYTES,
        sourceUrlPrefixes: ["https://github.com/", "https://docs.example/"],
      },
      ...(overrides.fetchImpl === undefined
        ? {}
        : { fetchImpl: overrides.fetchImpl }),
      // The default reader clones from github.com.
      gitReadBlob:
        overrides.gitReadBlob ??
        (() => Promise.reject(new Error("no network in tests"))),
      ...(overrides.gitSync === undefined
        ? {}
        : { gitSync: overrides.gitSync }),
      logger: noopLogger,
      manifests,
      sink,
      store,
    }),
    logger: noopLogger,
    store,
  });
  return { deps, manifests, sink, store };
};

const versionPayload = (overrides: Record<string, unknown> = {}) => ({
  content: "# Runbook\n\nRestart the node.",
  documentId: "0a1b2c3d-e00f-4a5b-8c9d-0e1f2a3b4c5d",
  externalId: "docs/runbook.md",
  format: "markdown",
  namespace: "homelab-docs",
  provenance: { commitSha: "abc123", ref: "main" },
  source: "git",
  title: "runbook.md",
  url: "https://github.com/gwkline/homelab/blob/abc123/docs/runbook.md",
  versionId: "0a1b2c3d-e00f-4a5b-8c9d-0e1f2a3b4c5d-v1",
  ...overrides,
});

const fakeReport = (overrides: Partial<GitSyncReport> = {}): GitSyncReport => ({
  added: 1,
  commitSha: "abc123",
  deleted: 0,
  excluded: 0,
  modified: 0,
  ops: [],
  renamed: 0,
  scanned: 1,
  skippedBinary: 0,
  skippedEmpty: 0,
  skippedSecret: 0,
  skippedTooLarge: 0,
  sourceKey: "git-abc",
  unchanged: 0,
  ...overrides,
});

const urlIngestInput = (
  overrides: Partial<IngestRequestInput> = {}
): IngestRequestInput => ({
  contentHash: "a".repeat(64),
  externalId: "notes/ops.md",
  idempotencyKey: null,
  namespace: "ops",
  provenance: { ingestedAt: "2026-10-01T00:00:00Z", ingestionEventId: null },
  source: {
    kind: "url",
    path: "notes/ops.md",
    ref: null,
    repo: null,
    sourceId: "ops-mirror",
    url: "https://docs.example/ops.md",
  },
  tags: [],
  title: null,
  version: { commit: null, versionId: "v1" },
  ...overrides,
});

const singleFileCommit = "a".repeat(40);
const singleFilePath = "docs/Runbook #1.md";
const singleFileBlobUrl = `https://github.com/gwkline/homelab/blob/${singleFileCommit}/docs/Runbook%20%231.md`;

it.each([
  {
    commit: singleFileCommit,
    expected: singleFileBlobUrl,
    url: "https://github.com/gwkline/homelab.git/",
  },
  {
    commit: singleFileCommit,
    expected: singleFileBlobUrl,
    url: singleFileBlobUrl,
  },
  {
    commit: null,
    expected: "https://github.com/gwkline/homelab",
    url: "https://github.com/gwkline/homelab",
  },
])(
  "single-file GitHub ingestion persists the expected citation for $url",
  async ({ commit, expected, url }) => {
    const { deps, sink, store } = rig();
    const content = "# Runbook";
    const input = makeIngestInput();
    await store.enqueueIngest({
      ...input,
      contentHash: sha256Hex(content),
      externalId: singleFilePath,
      source: { ...input.source, path: singleFilePath, url },
      version: { ...input.version, commit },
    });
    const cycle = await runWorkerCycle(
      deps({
        gitReadBlob: (request) => {
          assert.equal(request.path, singleFilePath);
          return Promise.resolve({
            commitSha: singleFileCommit,
            documentId: "doc-1",
            format: "markdown",
            text: content,
          });
        },
      })
    );
    assert.equal(cycle.completed, 1);
    assert.equal(sink.calls[0]?.url, expected);
    assert.equal(sink.calls[0]?.commit, commit);
  }
);

it("document-version jobs run chunk → embed → upsert and publish the ledger", async () => {
  const { deps, sink, store } = rig(4);
  const { job } = await store.enqueueDocumentVersion(
    versionPayload(),
    "homelab-docs"
  );
  const cycle = await runWorkerCycle(deps());
  assert.equal(cycle.completed, 1);
  const done = await store.getJob(job.jobId);
  assert.equal(done?.status, "succeeded");
  assert.equal(done?.documentsIngested, 1);
  assert.equal(done?.chunksIngested, 4, "chunk count comes from the sink");
  assert.equal(sink.calls.length, 1);
  assert.equal(sink.calls[0]?.content, "# Runbook\n\nRestart the node.");
  assert.equal(sink.calls[0]?.format, "markdown");
  assert.equal(sink.calls[0]?.source, "git");
  assert.equal(sink.calls[0]?.commit, "abc123");
  // The ledger records the version (citation commit + event id provenance).
  const sources = await store.listSources();
  assert.equal(sources[0]?.documentCount, 1);
  assert.equal(sources[0]?.chunkCount, 4);
});

it("document-version enqueue is idempotent on the version identity", async () => {
  const { store } = rig();
  const first = await store.enqueueDocumentVersion(
    versionPayload(),
    "homelab-docs"
  );
  assert.equal(first.duplicate, false);
  const again = await store.enqueueDocumentVersion(
    versionPayload(),
    "homelab-docs"
  );
  assert.equal(again.duplicate, true);
  assert.equal(again.job.jobId, first.job.jobId);
  // Changed content is a new event.
  const changed = await store.enqueueDocumentVersion(
    versionPayload({ content: "# Runbook\n\nDifferent." }),
    "homelab-docs"
  );
  assert.equal(changed.duplicate, false);
  assert.notEqual(changed.job.jobId, first.job.jobId);
});

it("malformed document-version payloads fail loudly, never ingest", async () => {
  const { deps, sink, store } = rig();
  await store.enqueueDocumentVersion(
    versionPayload({ content: "" }),
    "homelab-docs"
  );
  const cycle = await runWorkerCycle(deps());
  assert.equal(cycle.failed, 1);
  assert.equal(sink.calls.length, 0, "the sink was never called");
  const [source] = await store.listSources();
  assert.equal(source?.documentCount, 0);
});

it("parseDocumentVersionPayload accepts the git-source bridge shape", () => {
  const document: GitSourceDocument = {
    blobHash: "a".repeat(40),
    commitSha: "a".repeat(40),
    contentHash: "b".repeat(64),
    contentKind: "code",
    documentId: "0a1b2c3d-e00f-4a5b-8c9d-0e1f2a3b4c5d",
    externalId: "src/main.ts",
    firstCommitSha: "a".repeat(40),
    language: "ts",
    lineRange: { end: 3, start: 1 },
    namespace: "homelab-docs",
    path: "src/main.ts",
    previousBlobHash: null,
    previousContentHash: null,
    ref: "main",
    renamedFrom: null,
    repositoryUrl: "https://github.com/gwkline/homelab",
    source: "git",
    text: "const x = 1;\nconst y = 2;\n",
    title: "main.ts",
    url: "https://github.com/gwkline/homelab/blob/abc123/src/main.ts",
    version: 1,
  };
  const bridge = Effect.runSync(buildIngestJob(document));
  const parsed = parseDocumentVersionPayload(bridge.payload, "job-x");
  assert.equal(parsed.content, document.text);
  assert.equal(parsed.format, "code");
  assert.equal(parsed.source, "git");
  assert.equal(parsed.provenance?.["commitSha"], document.commitSha);
});

it("url document jobs fetch, verify the content hash, and ingest", async () => {
  const { deps, sink, store } = rig(2);
  const text = "# Notes\n\nSome ops notes.";
  const fetchImpl: typeof fetch = () =>
    Promise.resolve(new Response(text, { status: 200 }));

  const { job } = await store.enqueueIngest(
    urlIngestInput({ contentHash: sha256Hex(text) })
  );
  const cycle = await runWorkerCycle(deps({ fetchImpl }));
  assert.equal(cycle.completed, 1);
  assert.equal(sink.calls[0]?.content, text);
  assert.equal(sink.calls[0]?.format, "markdown", "format derived from path");
  assert.equal(sink.calls[0]?.source, "url");
  const done = await store.getJob(job.jobId);
  assert.equal(done?.chunksIngested, 2);
});

const fetchStaleText: typeof fetch = () =>
  Promise.resolve(
    new Response("# Notes\n\nNewer content upstream.", { status: 200 })
  );

it("a stale url event (hash mismatch) fails the job instead of ingesting", async () => {
  const { deps, sink, store } = rig();
  const { job } = await store.enqueueIngest(urlIngestInput());
  const cycle = await runWorkerCycle(deps({ fetchImpl: fetchStaleText }));
  assert.equal(cycle.failed, 1);
  assert.equal(sink.calls.length, 0);
  const failed = await store.getJob(job.jobId);
  assert.equal(failed?.status, "retryable");
  assert.match(failed?.error ?? "", /content hash mismatch/u);
});

const fetchUnavailable: typeof fetch = () =>
  Promise.resolve(new Response("nope", { status: 503 }));

it("fetch failures are job failures, not silent skips", async () => {
  const { deps, sink, store } = rig();
  await store.enqueueIngest(urlIngestInput());
  const cycle = await runWorkerCycle(deps({ fetchImpl: fetchUnavailable }));
  assert.equal(cycle.failed, 1);
  assert.equal(sink.calls.length, 0);
});

it("file sources are rejected with a routing hint", async () => {
  const { deps, sink, store } = rig();
  await store.enqueueIngest(
    urlIngestInput({
      source: {
        kind: "file",
        path: "notes/local.md",
        ref: null,
        repo: null,
        sourceId: "local",
        url: null,
      },
    })
  );
  const cycle = await runWorkerCycle(deps());
  assert.equal(cycle.failed, 1);
  assert.equal(sink.calls.length, 0);
});

const gitDocument = (path: string): GitSourceDocument => ({
  blobHash: "a".repeat(40),
  commitSha: "a".repeat(40),
  contentHash: "b".repeat(64),
  contentKind: "markdown",
  documentId: `id-${path.replaceAll("/", "-")}`,
  externalId: path,
  firstCommitSha: "a".repeat(40),
  language: "markdown",
  lineRange: { end: 2, start: 1 },
  namespace: "homelab-docs",
  path,
  previousBlobHash: null,
  previousContentHash: null,
  ref: "main",
  renamedFrom: null,
  repositoryUrl: "https://github.com/gwkline/homelab",
  source: "git",
  text: "# Doc\n\nbody",
  title: path.split("/").pop() ?? path,
  url: `https://github.com/gwkline/homelab/blob/abc123/${path}`,
  version: 1,
});

it("github source_sync enqueues document-version jobs and tombstones deletions", async () => {
  const { deps, manifests, sink, store } = rig();
  // Register the github source (an ingest event does that), then sync it.
  await store.enqueueIngest(
    makeIngestInput({
      contentHash: "a".repeat(64),
      idempotencyKey: null,
    })
  );
  const { job } = await store.enqueueSourceSync("homelab-docs");

  const gitSync = async (
    gitSourceStore: GitSourceStore
  ): Promise<GitSyncReport> => {
    // Simulate the real sync: one upsert, one tombstone, one manifest save.
    await Effect.runPromise(
      gitSourceStore.upsertDocument(gitDocument("docs/runbook.md"))
    );
    await Effect.runPromise(
      gitSourceStore.tombstoneDocument({
        blobHash: "c".repeat(40),
        contentHash: "d".repeat(64),
        documentId: "id-old",
        externalId: "docs/old.md",
        namespace: "homelab-docs",
        renamedTo: null,
        tombstoneCommitSha: "abc123",
        version: 1,
      })
    );
    await Effect.runPromise(
      gitSourceStore.saveManifest({
        commitSha: "abc123",
        entries: {},
        sourceKey: "git-abc",
      })
    );
    return fakeReport({ added: 1, deleted: 1 });
  };

  const cycle = await runWorkerCycle(deps({ gitSync }));
  assert.equal(cycle.completed, 1);
  const syncDone = await store.getJob(job.jobId);
  assert.equal(syncDone?.documentsIngested, 1, "added + modified + renamed");
  assert.equal(syncDone?.chunksIngested, 0, "chunks land with the child jobs");
  assert.deepEqual(sink.tombstoned, ["id-old"]);
  assert.equal(
    manifests.manifests.get("git-abc")?.commitSha,
    "abc123",
    "the manifest was persisted via the injected store"
  );

  // The enqueued child job is claimable as a document-version job.
  const [child] = await store.claim({ limit: 5, workerId: "child-worker" });
  assert.ok(child);
  assert.equal(child.kind, "document-version");
  assert.equal(child.payload.kind, "document-version");

  // A second sync with the same content dedupes the enqueue (no new job).
  const gitSyncAgain = async (
    gitSourceStore: GitSourceStore
  ): Promise<GitSyncReport> => {
    await Effect.runPromise(
      gitSourceStore.upsertDocument(gitDocument("docs/runbook.md"))
    );
    return fakeReport({ added: 0, unchanged: 1 });
  };
  await store.complete("child-worker", child.jobId, {
    chunksIngested: 1,
    documentsIngested: 1,
  });
  const { job: sync2 } = await store.enqueueSourceSync("homelab-docs");
  const second = await runWorkerCycle(deps({ gitSync: gitSyncAgain }));
  assert.equal(second.completed, 1);
  const sync2Done = await store.getJob(sync2.jobId);
  assert.equal(sync2Done?.documentsIngested, 0, "unchanged blobs dedupe");
});

it("a running source_sync cannot queue documents after source deletion", async () => {
  const { deps, manifests, store } = rig();
  const input = makeIngestInput();
  const { sourceId } = input.source;
  await store.enqueueIngest(input);
  await store.enqueueSourceSync(sourceId);
  await runWorkerCycle(
    deps({
      gitSync: async (gitSourceStore) => {
        await store.deleteSource(sourceId);
        await Effect.runPromise(
          gitSourceStore.upsertDocument(gitDocument("docs/runbook.md"))
        );
        return fakeReport({ added: 1 });
      },
    })
  );
  assert.equal(await store.getSource(sourceId), null);
  assert.equal(manifests.manifests.size, 0);
  const jobs = await store.claim({ limit: 5, workerId: "child-test" });
  assert.equal(
    jobs.some((job) => job.kind === "document-version"),
    false
  );
});

it.each([null, ""])(
  "github source_sync derives a clone URL for a repo-only registration (%s)",
  async (url) => {
    const { deps, store } = rig();
    const input = makeIngestInput();
    await store.enqueueIngest({ ...input, source: { ...input.source, url } });
    const { job } = await store.enqueueSourceSync(input.source.sourceId);

    const cycle = await runWorkerCycle(
      deps({
        gitSync: (_gitSourceStore, config) => {
          assert.equal(
            config.repositoryUrl,
            "https://github.com/gwkline/homelab.git"
          );
          return Promise.resolve(fakeReport());
        },
      })
    );

    assert.equal(cycle.completed, 1);
    const done = await store.getJob(job.jobId);
    assert.equal(done?.status, "succeeded");
  }
);

it("non-git source_sync is a clean no-op in phase one", async () => {
  const { deps, sink, store } = rig();
  await store.enqueueIngest(urlIngestInput());
  const { job } = await store.enqueueSourceSync("ops-mirror");
  const cycle = await runWorkerCycle(deps());
  assert.equal(cycle.completed, 1);
  const done = await store.getJob(job.jobId);
  assert.equal(done?.documentsIngested, 0);
  assert.equal(done?.chunksIngested, 0);
  assert.equal(sink.calls.length, 0, "no crawler ran");
});

/** An endless body that counts what the reader actually pulled. */
const endlessBody = (): {
  body: ReadableStream<Uint8Array>;
  pulled: () => number;
} => {
  const chunk = new Uint8Array(64 * 1024).fill(97);
  let pulled = 0;
  return {
    body: new ReadableStream<Uint8Array>({
      pull: (controller) => {
        pulled += chunk.byteLength;
        controller.enqueue(chunk);
      },
    }),
    pulled: () => pulled,
  };
};

it("an oversized url body is cut off at the cap, never buffered whole", async () => {
  const { deps, sink, store } = rig();
  const stream = endlessBody();
  const fetchImpl: typeof fetch = () =>
    Promise.resolve(new Response(stream.body, { status: 200 }));
  const { job } = await store.enqueueIngest(urlIngestInput());
  const cycle = await runWorkerCycle(deps({ fetchImpl }));
  assert.equal(cycle.failed, 1);
  assert.equal(sink.calls.length, 0);
  const failed = await store.getJob(job.jobId);
  assert.match(failed?.error ?? "", /above the 1048576 byte cap/u);
  assert.ok(
    stream.pulled() <= DEFAULT_MAX_CONTENT_BYTES + 4 * 64 * 1024,
    `read ${stream.pulled()} bytes of an endless body`
  );
});

it("a declared Content-Length over the cap fails before the body is read", async () => {
  const { deps, store } = rig();
  const stream = endlessBody();
  const fetchImpl: typeof fetch = () =>
    Promise.resolve(
      new Response(stream.body, {
        headers: { "content-length": String(DEFAULT_MAX_CONTENT_BYTES * 8) },
        status: 200,
      })
    );
  const { job } = await store.enqueueIngest(urlIngestInput());
  await runWorkerCycle(deps({ fetchImpl }));
  const failed = await store.getJob(job.jobId);
  assert.match(failed?.error ?? "", /byte cap/u);
  assert.ok(stream.pulled() <= 64 * 1024, `read ${stream.pulled()} bytes`);
});

// --- new ingest pipeline (src/ingest/**) --------------------------------

// A body with a distinctive token proves the pipeline never logs it.
const PARAGRAPHS = [
  "first paragraph guards the distinctive S3cr3tBody token",
  "second paragraph is ordinary filler text here",
  "third paragraph adds more ordinary filler text",
].join("\n\n");

// `processDocumentVersion` end to end: the chunker, embedding engine and
// statement builders over the in-memory PostgreSQL wire fake.

interface IngestScriptEntry {
  readonly answer: FakeAnswer;
  readonly text: string;
}

interface IngestStub {
  readonly fake: FakePostgres;
  readonly layer: ReturnType<typeof fakeLayer>;
}

const ingestRowAnswer = (
  columns: readonly string[],
  rows: readonly (readonly (string | null)[])[]
): FakeAnswer => ({
  _tag: "rows",
  columns: columns.map((name) => ({ name })),
  rows,
});

/**
 * Records every statement. Defaults mimic a fresh database; each scripted
 * entry (matched by substring) overrides one response, once.
 */
const ingestStub = (script: IngestScriptEntry[] = []): IngestStub => {
  const scripted = [...script];
  const responder: FakeResponder = (query) => {
    const override = scripted.findIndex((entry) =>
      query.text.includes(entry.text)
    );
    if (override !== -1) {
      const [entry] = scripted.splice(override, 1);
      if (entry !== undefined) {
        return entry.answer;
      }
    }
    if (query.text.includes("ON CONFLICT (namespace, source, external_id)")) {
      const id = query.parameters[0] ?? "";
      return ingestRowAnswer(["id", "version"], [[id, "1"]]);
    }
    if (query.text.includes("INSERT INTO document_version (id,")) {
      return ingestRowAnswer(["id"], [[query.parameters[0] ?? ""]]);
    }
    if (query.text.includes("INSERT INTO document_version (document_id,")) {
      return ingestRowAnswer(["id"], [["v-generated"]]);
    }
    return ingestRowAnswer([], []);
  };
  const fake = fakePostgres(responder);
  return { fake, layer: fakeLayer(fake) };
};

const ingestDoc = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  content: PARAGRAPHS,
  documentId: "doc-1",
  externalId: "docs/readme.md",
  format: "text",
  namespace: "homelab-docs",
  source: "file",
  title: "Readme",
  url: null,
  versionId: "v7",
  ...overrides,
});

const ingestConfig = (
  options: {
    baseDelayMs?: number;
    batchSize?: number;
    concurrency?: number;
    maxChars?: number;
    maxRetries?: number;
    provider?: EmbeddingProvider;
  } = {}
) =>
  Effect.gen(function* config() {
    return yield* resolveEmbeddingWorkerConfig({
      ...options,
      provider:
        options.provider ??
        (yield* createFakeEmbeddingProvider("fake/test-model")),
    });
  });

const runIngest = (
  document: unknown,
  config: EmbeddingWorkerConfig,
  stub: IngestStub,
  options: {
    jobId?: string;
    log?: (entry: IngestLogEntry) => void;
  } = {}
) =>
  Effect.provide(
    processDocumentVersion(document, { config, ...options }),
    stub.layer
  );

const chunkUpsertIndices = (fake: FakePostgres): number[] =>
  fake
    .queries()
    .map((query, index) =>
      query.text.startsWith("INSERT INTO chunks") ? index : -1
    )
    .filter((index) => index >= 0);

const fakeProviderThat = (
  poison: (input: string) => readonly number[] | null
) =>
  Effect.map(
    createFakeEmbeddingProvider("fake/test-model"),
    (base): EmbeddingProvider => ({
      ...base,
      embed: (inputs) =>
        Effect.map(base.embed(inputs), (vectors) =>
          vectors.map((vector, index) => poison(inputs[index] ?? "") ?? vector)
        ),
    })
  );

const rejectsChunkUpsert = (input: unknown, label: RegExp) =>
  Effect.gen(function* rejects() {
    const error = yield* Effect.flip(buildChunkUpsertQuery(input));
    assert.equal(error.kind, "statement");
    assert.match(error.message, label);
  });

it.live("ingest: happy path writes the document model before chunks", () =>
  Effect.gen(function* run() {
    const stub = ingestStub();
    const logs: IngestLogEntry[] = [];
    const outcome = yield* runIngest(
      ingestDoc(),
      yield* ingestConfig({ maxChars: 60 }),
      stub,
      { jobId: "job-1", log: (entry) => logs.push(entry) }
    );

    assert.equal(outcome.status, "ok");
    assert.equal(outcome.totalChunks, 3);
    assert.equal(outcome.embeddedCount, 3);
    assert.equal(outcome.model, "fake/test-model");
    assert.equal(outcome.documentId, "doc-1");
    assert.equal(outcome.versionId, "v7");
    assert.deepEqual(
      logs.map((entry) => entry.event),
      ["chunked", "embedded", "persisted"]
    );

    const [begin, namespace, document, lookup, version] = stub.fake.queries();
    assert.ok(version);
    assert.equal(begin?.text, "BEGIN");
    assert.equal(stub.fake.queries().at(-1)?.text, "COMMIT");
    assert.match(namespace?.text ?? "", /^INSERT INTO knowledge_namespace/u);
    assert.match(
      document?.text ?? "",
      /ON CONFLICT \(namespace, source, external_id\) DO UPDATE/u
    );
    assert.match(
      lookup?.text ?? "",
      /^SELECT id, document_id, version FROM document_version/u
    );
    assert.match(version.text, /^INSERT INTO document_version/u);
    assert.match(
      stub.fake.queries().at(-2)?.text ?? "",
      /^UPDATE chunks\s+SET valid_to = now\(\)/u
    );

    assert.deepEqual(document?.parameters.slice(0, 6), [
      "doc-1",
      "homelab-docs",
      "file",
      "docs/readme.md",
      "Readme",
      null,
    ]);
    assert.equal(document?.parameters[6], sha256Content(PARAGRAPHS));
    assert.deepEqual(lookup?.parameters, ["v7"]);
    assert.equal(version.parameters[0], "v7");
    assert.equal(version.parameters[1], "doc-1");
    assert.equal(version.parameters[3], sha256Content(PARAGRAPHS));
    assert.equal(version.parameters.length, 5);
    assert.equal(version.parameters[4], null);
  })
);

it.live("ingest: chunk upserts carry the full chunk contract", () =>
  Effect.gen(function* run() {
    const stub = ingestStub();
    const outcome = yield* runIngest(
      ingestDoc(),
      yield* ingestConfig({ maxChars: 60 }),
      stub
    );
    const indices = chunkUpsertIndices(stub.fake);
    assert.equal(indices.length, outcome.totalChunks);

    const upsertText = stub.fake.queries()[indices[0] ?? 0]?.text ?? "";
    for (const column of [
      "chunk_id",
      "document_id",
      "version_id",
      "namespace",
      "idx",
      "text",
      "content_hash",
      "anchors",
      "embedding",
      "embedding_model",
      "chunker_version",
    ]) {
      assert.ok(upsertText.includes(column), `upsert must write ${column}`);
    }
    assert.match(
      upsertText,
      /ON CONFLICT \(document_id, content_hash\) DO UPDATE SET/u
    );
    assert.match(
      upsertText,
      /embedding = COALESCE\(EXCLUDED.embedding, chunks.embedding\)/u
    );
    assert.match(
      upsertText,
      /embedding_model = COALESCE\(EXCLUDED.embedding_model, chunks.embedding_model\)/u
    );

    for (const [position, index] of indices.entries()) {
      const row = stub.fake.queries()[index]?.parameters ?? [];
      assert.match(String(row[0]), /^k_[0-9a-f]{32}$/u);
      assert.equal(row[1], "doc-1");
      assert.equal(row[2], "v7");
      assert.equal(row[3], "homelab-docs");
      const text = String(row[5]);
      assert.ok(text.length > 0);
      assert.equal(row[6], sha256Content(text));
      const anchors: unknown = JSON.parse(String(row[7]));
      assert.ok(Array.isArray(anchors));
      assert.ok(
        anchors.some(
          (anchor) =>
            typeof anchor === "object" &&
            anchor !== null &&
            "type" in anchor &&
            anchor.type === "offset"
        ),
        `chunk ${position} must carry an offset anchor`
      );
      assert.match(String(row[8]), /^\[[\d.,-]+\]$/u);
      assert.equal(
        String(row[8]).split(",").length,
        DEFAULT_EMBEDDING_DIMENSIONS
      );
      assert.equal(row[9], "fake/test-model");
      assert.equal(row[10], "chunk-v1");
    }
  })
);

it.live(
  "ingest: reprocessing the same version derives identical chunk rows",
  () =>
    Effect.gen(function* run() {
      const rowsFor = Effect.fnUntraced(function* rows() {
        const stub = ingestStub();
        yield* runIngest(
          ingestDoc(),
          yield* ingestConfig({ maxChars: 60 }),
          stub
        );
        return chunkUpsertIndices(stub.fake).map(
          (index) => stub.fake.queries()[index]?.parameters
        );
      });
      const first = yield* rowsFor();
      const second = yield* rowsFor();
      assert.deepEqual(second, first);
    })
);

it.live(
  "ingest: unchanged content resolves the existing document and version rows",
  () =>
    Effect.gen(function* run() {
      const stub = ingestStub([
        {
          answer: ingestRowAnswer(["id", "version"], []),
          text: "ON CONFLICT (namespace, source, external_id)",
        },
        {
          answer: ingestRowAnswer(["id", "version"], [["doc-existing", "3"]]),
          text: "SELECT id, version FROM document",
        },
        {
          answer: ingestRowAnswer(["id"], []),
          text: "INSERT INTO document_version (id,",
        },
        {
          answer: ingestRowAnswer(["id"], [["v-existing"]]),
          text: "SELECT id FROM document_version",
        },
      ]);
      const outcome = yield* runIngest(
        ingestDoc({ documentId: "doc-fresh", versionId: "v-fresh" }),
        yield* ingestConfig({ maxChars: 60 }),
        stub
      );
      assert.equal(outcome.documentId, "doc-existing");
      assert.equal(outcome.versionId, "v-existing");
      for (const index of chunkUpsertIndices(stub.fake)) {
        const row = stub.fake.queries()[index]?.parameters ?? [];
        assert.equal(row[1], "doc-existing");
        assert.equal(row[2], "v-existing");
      }
      const supersede = stub.fake.queries().at(-2);
      assert.equal(supersede?.parameters[0], "doc-existing");
      const versionInsert = stub.fake
        .queries()
        .find((query) =>
          query.text.startsWith("INSERT INTO document_version (id,")
        );
      assert.equal(versionInsert?.parameters[0], "v-fresh");
      assert.equal(versionInsert?.parameters[1], "doc-existing");
      assert.equal(versionInsert?.parameters[3], sha256Content(PARAGRAPHS));
    })
);

it.live(
  "ingest: a replay that recomputes a claimed version id uses a generated id",
  () =>
    Effect.gen(function* run() {
      const stub = ingestStub([
        {
          answer: ingestRowAnswer(
            ["id", "document_id", "version"],
            [["v7", "doc-1", "3"]]
          ),
          text: "SELECT id, document_id, version FROM document_version WHERE id = $1",
        },
        {
          answer: ingestRowAnswer(["id"], [["v-generated"]]),
          text: "INSERT INTO document_version (document_id,",
        },
      ]);
      const outcome = yield* runIngest(
        ingestDoc({ commit: "a".repeat(40) }),
        yield* ingestConfig({ maxChars: 60 }),
        stub
      );
      assert.equal(outcome.status, "ok");
      assert.ok(
        !stub.fake
          .queries()
          .some((query) =>
            query.text.includes("INSERT INTO document_version (id,")
          )
      );
      const generated = stub.fake
        .queries()
        .find((query) =>
          query.text.startsWith("INSERT INTO document_version (document_id,")
        );
      assert.equal(generated?.parameters[0], "doc-1");
      assert.equal(generated?.parameters[2], sha256Content(PARAGRAPHS));
      assert.equal(generated?.parameters[3], "a".repeat(40));
      for (const index of chunkUpsertIndices(stub.fake)) {
        const row = stub.fake.queries()[index]?.parameters ?? [];
        assert.equal(row[2], "v-generated");
      }
    })
);

it.live(
  "ingest: a version id claimed by this exact row is cited without inserting",
  () =>
    Effect.gen(function* run() {
      const stub = ingestStub([
        {
          answer: ingestRowAnswer(
            ["id", "document_id", "version"],
            [["v7", "doc-1", "1"]]
          ),
          text: "SELECT id, document_id, version FROM document_version WHERE id = $1",
        },
      ]);
      const outcome = yield* runIngest(
        ingestDoc(),
        yield* ingestConfig({ maxChars: 60 }),
        stub
      );
      assert.equal(outcome.status, "ok");
      assert.ok(
        !stub.fake
          .queries()
          .some((query) => query.text.includes("INSERT INTO document_version"))
      );
      for (const index of chunkUpsertIndices(stub.fake)) {
        const row = stub.fake.queries()[index]?.parameters ?? [];
        assert.equal(row[2], "v7");
      }
    })
);

it.live(
  "ingest: one invalid vector fails only its chunk; valid batchmates still embed",
  () =>
    Effect.gen(function* run() {
      const provider = yield* fakeProviderThat((input) =>
        input.includes("S3cr3tBody") ? [0.1, 0.2, 0.3] : null
      );
      const stub = ingestStub();
      const outcome = yield* runIngest(
        ingestDoc(),
        yield* ingestConfig({ maxChars: 60, provider }),
        stub,
        { jobId: "job-poison" }
      );
      assert.equal(outcome.status, "partial");
      assert.equal(outcome.failedChunks.length, 1);
      assert.match(
        outcome.failedChunks[0]?.reason ?? "",
        /3 dimensions, expected 384/u
      );
      assert.match(outcome.failedChunks[0]?.chunkId ?? "", /^k_[0-9a-f]{32}$/u);
      assert.equal(outcome.embeddedCount, 2);

      const upserts = chunkUpsertIndices(stub.fake).map(
        (index) => stub.fake.queries()[index]?.parameters ?? []
      );
      const poisonedRow = upserts.find((row) =>
        String(row[5]).includes("S3cr3tBody")
      );
      assert.ok(poisonedRow, "the failed chunk's text row is still persisted");
      assert.equal(poisonedRow[8], null, "no embedding for the invalid chunk");
      assert.equal(poisonedRow[9], null, "no model tag without an embedding");
      for (const row of upserts) {
        if (row !== poisonedRow) {
          assert.match(String(row[8]), /^\[/u);
          assert.equal(row[9], "fake/test-model");
        }
      }
    })
);

it.live("ingest: logs carry identifiers but never document bodies", () =>
  Effect.gen(function* run() {
    const logs: IngestLogEntry[] = [];
    const outcome = yield* runIngest(
      ingestDoc(),
      yield* ingestConfig({ maxChars: 60 }),
      ingestStub(),
      { jobId: "job-1", log: (entry) => logs.push(entry) }
    );
    const serialized = JSON.stringify(logs);
    assert.ok(logs.every((entry) => entry.jobId === "job-1"));
    assert.ok(serialized.includes("doc-1"));
    assert.ok(serialized.includes("v7"));
    assert.ok(
      !serialized.includes("S3cr3tBody"),
      "chunk text must never be logged"
    );
    assert.equal(outcome.jobId, "job-1");
  })
);

it.live("ingest: provider requests are batched and concurrency is capped", () =>
  Effect.gen(function* run() {
    let inFlight = 0;
    let peak = 0;
    const sizes: number[] = [];
    const base = yield* createFakeEmbeddingProvider("fake/test-model");
    const provider: EmbeddingProvider = {
      ...base,
      embed: (inputs) =>
        Effect.gen(function* tracked() {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          sizes.push(inputs.length);
          try {
            return yield* base.embed(inputs);
          } finally {
            inFlight -= 1;
          }
        }),
    };
    const stub = ingestStub();
    const outcome = yield* runIngest(
      ingestDoc({
        content: ["aaaa", "bbbb", "cccc", "dddd", "eeee"].join("\n\n"),
        documentId: "doc-batches",
        versionId: "v1",
      }),
      yield* ingestConfig({
        batchSize: 2,
        concurrency: 2,
        maxChars: 5,
        provider,
      }),
      stub
    );
    assert.equal(outcome.status, "ok");
    assert.equal(outcome.totalChunks, 5);
    assert.deepEqual(sizes, [2, 2, 1], "batchSize bounds every request");
    assert.ok(peak <= 2, `concurrency must stay <= 2, peaked at ${peak}`);
  })
);

it.live("ingest: retryable provider failures back off and recover", () =>
  Effect.gen(function* run() {
    const base = yield* createFakeEmbeddingProvider("fake/test-model");
    let calls = 0;
    const flaky: EmbeddingProvider = {
      ...base,
      embed: (inputs) =>
        Effect.suspend(() => {
          calls += 1;
          if (calls <= 2) {
            return Effect.fail(
              embeddingProviderError(
                "server",
                "embedding provider returned HTTP 503"
              )
            );
          }
          return base.embed(inputs);
        }),
    };
    const outcome = yield* runIngest(
      ingestDoc({ content: "retry me please", documentId: "doc-retry" }),
      yield* ingestConfig({
        baseDelayMs: 1,
        maxChars: 5,
        maxRetries: 3,
        provider: flaky,
      }),
      ingestStub()
    );
    assert.equal(outcome.status, "ok");
    assert.equal(calls, 3, "two retries then success");
  })
);

it.live("ingest: a non-retryable 4xx fails fast; text rows still persist", () =>
  Effect.gen(function* run() {
    const base = yield* createFakeEmbeddingProvider("fake/test-model");
    let calls = 0;
    const stubborn: EmbeddingProvider = {
      ...base,
      embed: () =>
        Effect.suspend(() => {
          calls += 1;
          return Effect.fail(
            embeddingProviderError(
              "http",
              "embedding provider returned HTTP 400",
              { retryable: false, status: 400 }
            )
          );
        }),
    };
    const stub = ingestStub();
    const outcome = yield* runIngest(
      ingestDoc({ content: "doomed content", documentId: "doc-400" }),
      yield* ingestConfig({
        maxChars: 100,
        maxRetries: 5,
        provider: stubborn,
      }),
      stub
    );
    assert.equal(calls, 1, "4xx must not be retried");
    assert.equal(outcome.status, "partial");
    assert.equal(outcome.failedChunks.length, outcome.totalChunks);
    for (const index of chunkUpsertIndices(stub.fake)) {
      const row = stub.fake.queries()[index]?.parameters ?? [];
      assert.equal(row[8], null, "no embedding for failed chunks");
      assert.equal(row[9], null, "no model tag without an embedding");
    }
  })
);

it.live("ingest: a database failure rolls the whole version swap back", () =>
  Effect.gen(function* run() {
    const stub = ingestStub([
      {
        answer: {
          _tag: "error",
          code: "42P01",
          message: 'relation "chunks" does not exist',
        },
        text: "INSERT INTO chunks",
      },
    ]);
    const failure = yield* Effect.flip(
      runIngest(
        ingestDoc({ content: "alpha beta" }),
        yield* ingestConfig({}),
        stub
      )
    );
    assert.ok(failure instanceof IngestError && failure.kind === "database");
    assert.equal(stub.fake.queries().at(-1)?.text, "ROLLBACK");
  })
);

it.live(
  "ingest: changed content re-hashes every chunk and supersedes the old version",
  () =>
    Effect.gen(function* run() {
      const first = ingestStub();
      const firstOutcome = yield* runIngest(
        ingestDoc(),
        yield* ingestConfig({ maxChars: 60 }),
        first
      );
      const firstHashes = chunkUpsertIndices(first.fake).map((index) =>
        String(first.fake.queries()[index]?.parameters[6])
      );

      const second = ingestStub();
      const secondOutcome = yield* runIngest(
        ingestDoc({
          content: "totally different content now",
          versionId: "v8",
        }),
        yield* ingestConfig({ maxChars: 500 }),
        second,
        { jobId: "job-2" }
      );
      assert.equal(secondOutcome.versionId, "v8");
      assert.ok(secondOutcome.totalChunks >= 1);
      const supersede = second.fake.queries().at(-2);
      assert.equal(supersede?.parameters[0], "doc-1");
      const secondHashes = chunkUpsertIndices(second.fake).map((index) =>
        String(second.fake.queries()[index]?.parameters[6])
      );
      assert.equal(secondHashes.length, secondOutcome.totalChunks);
      assert.ok(secondHashes.every((hash) => /^[0-9a-f]{64}$/u.test(hash)));
      const firstHashSet = new Set(firstHashes);
      assert.ok(
        secondHashes.every((hash) => !firstHashSet.has(hash)),
        "changed content re-hashes every chunk"
      );
      assert.ok(firstOutcome.totalChunks >= 1);
    })
);

it.live(
  "ingest: chunk upsert and supersede builders validate their inputs",
  () =>
    Effect.gen(function* run() {
      const valid = {
        anchors: [],
        chunkId: "k_abc",
        chunkerVersion: "chunk-v1",
        contentHash: "a".repeat(64),
        documentId: "d",
        embedding: null,
        embeddingModel: null,
        idx: 0,
        namespace: "n",
        text: "t",
        versionId: "v",
      };
      yield* rejectsChunkUpsert(
        { ...valid, embedding: [0, 0] },
        /together or neither/u
      );
      yield* rejectsChunkUpsert(
        { ...valid, embeddingModel: "m" },
        /together or neither/u
      );
      yield* rejectsChunkUpsert(
        { ...valid, chunkerVersion: "" },
        /chunk upsert/u
      );
      yield* rejectsChunkUpsert(
        { ...valid, contentHash: "nope" },
        /chunk upsert/u
      );
      yield* rejectsChunkUpsert({ ...valid, idx: -1 }, /chunk upsert/u);
      yield* rejectsChunkUpsert({ ...valid, text: "" }, /chunk upsert/u);
      yield* rejectsChunkUpsert(
        { ...valid, namespace: "bad ns" },
        /chunk upsert/u
      );

      const built = yield* buildChunkUpsertQuery(valid);
      assert.match(built.text, /embedding = COALESCE/u);
      assert.deepEqual(built.params.slice(0, 4), ["k_abc", "d", "v", "n"]);

      const supersede = yield* buildSupersedeChunksQuery({
        documentId: "doc-1",
        keepContentHashes: ["b".repeat(64)],
      });
      assert.match(supersede.text, /NOT \(content_hash = ANY\(\$2\)\)/u);
      assert.deepEqual(supersede.params, ["doc-1", ["b".repeat(64)]]);
      yield* Effect.flip(
        buildSupersedeChunksQuery({
          documentId: "doc-1",
          keepContentHashes: ["not-a-hash"],
        })
      );
      yield* Effect.flip(
        buildSupersedeChunksQuery({ documentId: "", keepContentHashes: [] })
      );

      const current = yield* buildDocumentCurrentVersionQuery({
        externalId: "a.md",
        namespace: "ns",
        source: "file",
      });
      assert.deepEqual(current.params, ["ns", "file", "a.md"]);
      assert.match(
        current.text,
        /SELECT id, version FROM document\s+WHERE namespace = \$1 AND source = \$2 AND external_id = \$3/u
      );
      yield* Effect.flip(
        buildDocumentCurrentVersionQuery({
          externalId: "a.md",
          namespace: "bad ns!",
          source: "file",
        })
      );

      const versionId = yield* buildDocumentVersionIdQuery({
        documentId: "doc-1",
        version: 3,
      });
      assert.deepEqual(versionId.params, ["doc-1", 3]);
      assert.match(
        versionId.text,
        /SELECT id FROM document_version\s+WHERE document_id = \$1 AND version = \$2/u
      );
      yield* Effect.flip(
        buildDocumentVersionIdQuery({ documentId: "doc-1", version: 0 })
      );
    })
);
