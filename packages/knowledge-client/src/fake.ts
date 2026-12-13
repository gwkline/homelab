import type {
  KnowledgeHit,
  KnowledgeIngestJob,
  KnowledgeSearchResponse,
  KnowledgeSource,
} from "@homelab/domain/knowledge";
import { Effect, Layer, Ref } from "effect";

import { decodeRecordId, decodeSearchRequest } from "./decode.ts";
import type { KnowledgeClientError } from "./errors.ts";
import { knowledgeClientError } from "./errors.ts";
import { KnowledgeClient } from "./knowledge-client.ts";
import type {
  KnowledgeClientService,
  KnowledgeSearchRequest,
} from "./knowledge-client.ts";

// Fixture timestamps are fixed so a dev console and a test assert the same
// strings no matter when they run.
const AT = "2026-12-09T09:00:00.000Z";
const EARLIER = "2026-12-09T08:58:30.000Z";
const OLDER = "2026-12-06T09:00:00.000Z";

const sources: readonly KnowledgeSource[] = [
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

// One current and one superseded hit, so a caller can prove that
// `includeSuperseded` is what re-exposes history and nothing else does.
const hits: readonly KnowledgeHit[] = [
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

const succeededJob = (
  sourceId: string,
  namespace: string
): KnowledgeIngestJob => ({
  attempts: 1,
  chunksIngested: 41,
  documentsIngested: 3,
  enqueuedAt: AT,
  error: null,
  finishedAt: AT,
  jobId: `sync-${sourceId}`,
  kind: "source_sync",
  maxAttempts: 3,
  namespace,
  priority: 0,
  provenance: null,
  sourceId,
  startedAt: EARLIER,
  status: "succeeded",
});

const pendingJob = (
  sourceId: string,
  namespace: string
): KnowledgeIngestJob => ({
  attempts: 0,
  chunksIngested: null,
  documentsIngested: null,
  enqueuedAt: AT,
  error: null,
  finishedAt: null,
  jobId: `sync-${sourceId}`,
  kind: "source_sync",
  maxAttempts: 3,
  namespace,
  priority: 0,
  provenance: null,
  sourceId,
  startedAt: null,
  status: "pending",
});

const namespaceOf = (sourceId: string): string =>
  sources.find((source) => source.sourceId === sourceId)?.namespace ??
  "default";

// The fixture boundary: the same shapes the live layer decodes, answering
// from seeded rows. A triggered sync reports pending and then succeeds on
// the next poll, so a caller's progress loop runs against it unchanged.
export const KnowledgeClientFake = Layer.effect(
  KnowledgeClient,
  Effect.gen(function* () {
    const jobs = yield* Ref.make<ReadonlyMap<string, KnowledgeIngestJob>>(
      new Map()
    );

    const search = (
      request: KnowledgeSearchRequest
    ): Effect.Effect<KnowledgeSearchResponse, KnowledgeClientError> =>
      decodeSearchRequest(request).pipe(
        Effect.map((valid) => {
          const includeSuperseded = valid.filters?.includeSuperseded === true;
          const results = hits.filter(
            (hit) => includeSuperseded || hit.version.status !== "superseded"
          );
          return {
            mode: valid.mode ?? "hybrid",
            namespace: valid.namespace ?? "default",
            results,
            runId: "run_fixture",
            topK: valid.topK ?? 5,
            totalCandidates: results.length,
          };
        })
      );

    const service: KnowledgeClientService = {
      listSources: Effect.succeed(sources),
      search,
      syncJob: (jobId) =>
        decodeRecordId(jobId).pipe(
          Effect.flatMap((id) =>
            Ref.get(jobs).pipe(
              Effect.flatMap((known) => {
                const job = known.get(id);
                if (job === undefined) {
                  return Effect.fail(
                    knowledgeClientError(
                      "http",
                      "knowledge API answered 404",
                      404
                    )
                  );
                }
                return Effect.succeed(
                  succeededJob(job.sourceId, job.namespace)
                );
              })
            )
          )
        ),
      triggerSync: (sourceId) =>
        decodeRecordId(sourceId).pipe(
          Effect.flatMap((id) => {
            const job = pendingJob(id, namespaceOf(id));
            return Ref.update(
              jobs,
              (known) => new Map([...known, [job.jobId, job] as const])
            ).pipe(Effect.as(job));
          })
        ),
    };
    return KnowledgeClient.of(service);
  })
);
