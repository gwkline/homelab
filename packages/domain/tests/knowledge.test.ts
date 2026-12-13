import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import {
  KnowledgeAnchor,
  KnowledgeChunk,
  KnowledgeDocument,
  KnowledgeDocumentVersion,
  KnowledgeHit,
  KnowledgeIngestJob,
  KnowledgeSearchResponse,
  KnowledgeSource,
  KnowledgeSourceList,
} from "../src/knowledge.ts";

const decodeAnchor = Schema.decodeUnknownResult(KnowledgeAnchor);
const encodeAnchor = Schema.encodeSync(KnowledgeAnchor);
const decodeChunk = Schema.decodeUnknownResult(KnowledgeChunk);
const encodeChunk = Schema.encodeSync(KnowledgeChunk);
const decodeVersion = Schema.decodeUnknownResult(KnowledgeDocumentVersion);
const encodeVersion = Schema.encodeSync(KnowledgeDocumentVersion);
const decodeHit = Schema.decodeUnknownResult(KnowledgeHit);
const encodeHit = Schema.encodeSync(KnowledgeHit);
const decodeSearch = Schema.decodeUnknownResult(KnowledgeSearchResponse);
const encodeSearch = Schema.encodeSync(KnowledgeSearchResponse);
const decodeDocument = Schema.decodeUnknownResult(KnowledgeDocument);
const encodeDocument = Schema.encodeSync(KnowledgeDocument);
const decodeSource = Schema.decodeUnknownResult(KnowledgeSource);
const encodeSource = Schema.encodeSync(KnowledgeSource);
const decodeSourceList = Schema.decodeUnknownResult(KnowledgeSourceList);
const encodeSourceList = Schema.encodeSync(KnowledgeSourceList);
const decodeJob = Schema.decodeUnknownResult(KnowledgeIngestJob);
const encodeJob = Schema.encodeSync(KnowledgeIngestJob);

const hash = "a".repeat(64);
const at = "2026-12-09T00:31:07Z";
const offset = { end: 84, start: 9, type: "offset" } as const;
const heading = { type: "heading", value: "Sync jobs" } as const;
const version = {
  commit: "abc1234def",
  createdAt: at,
  status: "current",
  versionId: "doc-1-v2",
} as const;
const oldVersion = {
  commit: null,
  createdAt: "2026-12-06T00:00:00Z",
  status: "superseded",
  versionId: "doc-1-v1",
} as const;
const chunk = {
  anchors: [offset, heading],
  chunkId: "chunk-1",
  documentId: "doc-1",
  namespace: "homelab-docs",
  provenance: { ingestedAt: at, ingestionEventId: "evt-2" },
  source: {
    kind: "github",
    path: "docs/knowledge.md",
    sourceId: "gwkline/homelab",
    url: "https://github.com/gwkline/homelab/blob/abc1234/docs/knowledge.md",
  },
  tags: ["docs"],
  text: "Sync jobs are claimed with FOR UPDATE SKIP LOCKED so two workers never take one row.",
  title: "Knowledge architecture",
  version,
} as const;
const hit = {
  ...chunk,
  scores: {
    bm25: { rank: 2, score: 3.14 },
    fused: { rank: 1, score: 0.032787 },
    vector: { rank: 1, score: 0.87 },
  },
} as const;
const oldHit = {
  ...chunk,
  anchors: [offset],
  provenance: { ingestedAt: "2026-12-06T00:00:00Z", ingestionEventId: null },
  scores: {
    bm25: { rank: 1, score: 4.2 },
    fused: { rank: 2, score: 0.032258 },
    vector: null,
  },
  tags: [],
  text: "Superseded design notes kept for citation history only.",
  title: "Old design",
  version: oldVersion,
} as const;
const search = {
  mode: "hybrid",
  namespace: "homelab-docs",
  results: [hit, oldHit],
  runId: "run_test",
  topK: 5,
  totalCandidates: 2,
} as const;
const document = {
  contentHash: hash,
  createdAt: at,
  deletedAt: null,
  documentId: "doc-1",
  externalId: "docs/knowledge.md",
  namespace: "homelab-docs",
  source: "git",
  title: "Knowledge architecture",
  updatedAt: at,
  url: "https://github.com/gwkline/homelab/blob/abc1234/docs/knowledge.md",
  version: 2,
} as const;
const source = {
  chunkCount: 340,
  currentJob: {
    jobId: "sync-job-9",
    startedAt: "2026-12-09T00:29:00Z",
    status: "running",
  },
  documentCount: 12,
  kind: "github",
  lastError: { at: "2026-12-08T00:00:00Z", message: "fetch ECONNRESET" },
  lastSyncAt: "2026-12-08T00:00:00Z",
  namespace: "homelab-docs",
  path: "docs",
  ref: "main",
  repo: "gwkline/homelab",
  sourceId: "homelab-docs",
  url: "https://github.com/gwkline/homelab",
} as const;
const job = {
  attempts: 1,
  chunksIngested: 41,
  documentsIngested: 3,
  duplicate: true,
  enqueuedAt: at,
  error: null,
  finishedAt: "2026-12-09T00:32:00Z",
  jobId: "sync-job-1",
  kind: "source_sync",
  maxAttempts: 5,
  namespace: "homelab-docs",
  priority: 0,
  provenance: { ingestedAt: at, ingestionEventId: "evt-2" },
  sourceId: "homelab-docs",
  startedAt: at,
  status: "succeeded",
} as const;
const mistyped = (base: object, patch: Readonly<Record<string, unknown>>) => ({
  ...base,
  ...patch,
});

it("anchors round-trip through decode and encode", () => {
  for (const sample of [offset, heading]) {
    assert.deepEqual(
      encodeAnchor(Result.getOrThrow(decodeAnchor(sample))),
      sample
    );
  }
});

it("document versions round-trip through decode and encode", () => {
  for (const sample of [version, oldVersion]) {
    assert.deepEqual(
      encodeVersion(Result.getOrThrow(decodeVersion(sample))),
      sample
    );
  }
});

it("chunks round-trip through decode and encode", () => {
  assert.deepEqual(encodeChunk(Result.getOrThrow(decodeChunk(chunk))), chunk);
});

it("hits and search responses round-trip through decode and encode", () => {
  for (const sample of [hit, oldHit]) {
    assert.deepEqual(encodeHit(Result.getOrThrow(decodeHit(sample))), sample);
  }
  assert.deepEqual(
    encodeSearch(Result.getOrThrow(decodeSearch(search))),
    search
  );
});

it("documents round-trip through decode and encode", () => {
  assert.deepEqual(
    encodeDocument(Result.getOrThrow(decodeDocument(document))),
    document
  );
});

it("sources and their list round-trip through decode and encode", () => {
  assert.deepEqual(
    encodeSource(Result.getOrThrow(decodeSource(source))),
    source
  );
  const list = { sources: [source] } as const;
  assert.deepEqual(
    encodeSourceList(Result.getOrThrow(decodeSourceList(list))),
    list
  );
});

it("ingest jobs round-trip through decode and encode", () => {
  assert.deepEqual(encodeJob(Result.getOrThrow(decodeJob(job))), job);
});

it("refuses a source kind, job kind or job state outside the queue", () => {
  assert.isTrue(
    Result.isFailure(decodeSource(mistyped(source, { kind: "s3" })))
  );
  assert.isTrue(Result.isFailure(decodeJob(mistyped(job, { kind: "ingest" }))));
  assert.isTrue(Result.isFailure(decodeJob(mistyped(job, { status: "done" }))));
  assert.isTrue(
    Result.isFailure(
      decodeSource(
        mistyped(source, {
          currentJob: { jobId: "sync-job-9", startedAt: null, status: "lost" },
        })
      )
    )
  );
});

it("refuses an unknown retrieval mode, version status or document source", () => {
  assert.isTrue(
    Result.isFailure(decodeSearch(mistyped(search, { mode: "keyword" })))
  );
  assert.isTrue(
    Result.isFailure(decodeVersion(mistyped(version, { status: "stale" })))
  );
  assert.isTrue(
    Result.isFailure(decodeDocument(mistyped(document, { source: "s3" })))
  );
});

it("refuses identifiers, hashes and counts that cannot be readings", () => {
  for (const patch of [
    { namespace: "Homelab-Docs" },
    { namespace: "-docs" },
    { sourceId: "-bad" },
    { chunkCount: -1 },
    { documentCount: 1.5 },
  ]) {
    assert.isTrue(Result.isFailure(decodeSource(mistyped(source, patch))));
  }
  for (const patch of [
    { jobId: "-bad" },
    { attempts: -1 },
    { maxAttempts: 0 },
    { finishedAt: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decodeJob(mistyped(job, patch))));
  }
  for (const patch of [
    { contentHash: "A".repeat(64) },
    { contentHash: "abc" },
    { externalId: "" },
    { version: 0 },
  ]) {
    assert.isTrue(Result.isFailure(decodeDocument(mistyped(document, patch))));
  }
});

it("refuses anchors that cannot locate text", () => {
  for (const sample of [
    { end: 4, start: -1, type: "offset" },
    { end: 4, type: "offset" },
    { type: "heading", value: "" },
    { type: "line", value: "L1" },
  ]) {
    assert.isTrue(Result.isFailure(decodeAnchor(sample)));
  }
});

it("refuses a hit without citable text, anchors or a fused rank", () => {
  for (const patch of [
    { text: "" },
    { anchors: [] },
    { title: undefined },
    { scores: { bm25: null, vector: null } },
    {
      scores: {
        bm25: null,
        fused: { rank: 0, score: 0.1 },
        vector: null,
      },
    },
  ]) {
    assert.isTrue(Result.isFailure(decodeHit(mistyped(hit, patch))));
  }
  assert.isTrue(
    Result.isFailure(decodeSearch(mistyped(search, { totalCandidates: -1 })))
  );
});
