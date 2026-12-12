import type {
  KnowledgeHit,
  KnowledgeIngestJob,
  KnowledgeSearchResponse,
  KnowledgeSource,
} from "@homelab/domain/knowledge";

const AT = "2026-12-09T09:00:00.000Z";
const EARLIER = "2026-12-09T08:58:30.000Z";
const OLDER = "2026-12-06T09:00:00.000Z";

export const sources: readonly KnowledgeSource[] = [
  {
    chunkCount: 340,
    currentJob: null,
    documentCount: 12,
    kind: "github",
    lastError: null,
    lastSyncAt: AT,
    namespace: "homelab-docs",
    path: null,
    ref: "main",
    repo: "gwkline/homelab",
    sourceId: "homelab-docs",
    url: "https://github.com/gwkline/homelab",
  },
  {
    chunkCount: 77,
    currentJob: { jobId: "sync-job-9", startedAt: EARLIER, status: "running" },
    documentCount: 3,
    kind: "url",
    lastError: { at: OLDER, message: "fetch ECONNRESET" },
    lastSyncAt: OLDER,
    namespace: "ops",
    path: null,
    ref: null,
    repo: null,
    sourceId: "runbook-mirror",
    url: "https://docs.internal/runbook",
  },
];

export const sourceList = { sources };

export const hits: readonly KnowledgeHit[] = [
  {
    anchors: [
      { end: 84, start: 9, type: "offset" },
      { type: "heading", value: "Sync jobs" },
    ],
    chunkId: "chunk-1",
    documentId: "doc-1",
    namespace: "homelab-docs",
    provenance: { ingestedAt: AT, ingestionEventId: "evt-2" },
    scores: {
      bm25: { rank: 2, score: 3.14 },
      fused: { rank: 1, score: 0.032787 },
      vector: { rank: 1, score: 0.87 },
    },
    source: {
      kind: "github",
      path: "docs/knowledge.md",
      sourceId: "gwkline/homelab",
      url: "https://github.com/gwkline/homelab/blob/abc1234/docs/knowledge.md",
    },
    tags: ["docs"],
    text: "Sync jobs are claimed with FOR UPDATE SKIP LOCKED so two workers never take one ingest_job row.",
    title: "Knowledge architecture",
    version: {
      commit: "abc1234def",
      createdAt: AT,
      status: "current",
      versionId: "doc-1-v2",
    },
  },
  {
    anchors: [{ end: 40, start: 0, type: "offset" }],
    chunkId: "chunk-2",
    documentId: "doc-2",
    namespace: "homelab-docs",
    provenance: { ingestedAt: OLDER, ingestionEventId: "evt-1" },
    scores: {
      bm25: { rank: 1, score: 4.2 },
      fused: { rank: 2, score: 0.032258 },
      vector: null,
    },
    source: {
      kind: "github",
      path: "docs/old.md",
      sourceId: "gwkline/homelab",
      url: "https://github.com/gwkline/homelab/blob/0ld123/docs/old.md",
    },
    tags: [],
    text: "Superseded design notes kept for citation history only.",
    title: "Old design",
    version: {
      commit: "0ld123",
      createdAt: OLDER,
      status: "superseded",
      versionId: "doc-2-v1",
    },
  },
];

export const currentSearchResponse: KnowledgeSearchResponse = {
  mode: "hybrid",
  namespace: "homelab-docs",
  results: hits.filter((hit) => hit.version.status === "current"),
  runId: "run_test",
  topK: 5,
  totalCandidates: 1,
};

export const allSearchResponse: KnowledgeSearchResponse = {
  ...currentSearchResponse,
  results: hits,
  totalCandidates: 2,
};

export const succeededJob: KnowledgeIngestJob = {
  attempts: 1,
  chunksIngested: 41,
  documentsIngested: 3,
  enqueuedAt: AT,
  error: null,
  finishedAt: AT,
  jobId: "sync-job-1",
  kind: "source_sync",
  maxAttempts: 3,
  namespace: "homelab-docs",
  priority: 0,
  provenance: null,
  sourceId: "homelab-docs",
  startedAt: EARLIER,
  status: "succeeded",
};

export const queuedJob: KnowledgeIngestJob = {
  ...succeededJob,
  attempts: 0,
  chunksIngested: null,
  documentsIngested: null,
  finishedAt: null,
  status: "pending",
};
