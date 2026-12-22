import type {
  KnowledgeIngestJob,
  KnowledgeSource,
} from "@homelab/domain/knowledge";
import { Effect, Layer } from "effect";

import { KnowledgeCorpus } from "./knowledge-corpus.ts";
import type { KnowledgeFixtureState } from "./knowledge-search-fixture.ts";

const at = "2026-12-20T14:34:00.000Z";
const source: KnowledgeSource = {
  chunkCount: 72,
  currentJob: null,
  documentCount: 18,
  kind: "github",
  lastError: null,
  lastSyncAt: at,
  namespace: "personal",
  path: "docs",
  ref: "main",
  repo: "gwkline/homelab",
  sourceId: "personal-homelab",
  url: "https://github.com/gwkline/homelab",
};
const queued: KnowledgeIngestJob = {
  attempts: 0,
  chunksIngested: null,
  documentsIngested: null,
  enqueuedAt: at,
  error: null,
  finishedAt: null,
  jobId: "sync-personal-homelab",
  kind: "source_sync",
  maxAttempts: 3,
  namespace: source.namespace,
  priority: 0,
  provenance: null,
  sourceId: source.sourceId,
  startedAt: null,
  status: "pending",
};

export const KnowledgeCorpusFixture = (state: KnowledgeFixtureState) =>
  Layer.sync(KnowledgeCorpus, () => {
    let job: KnowledgeIngestJob | null = null;
    return {
      job: (jobId) =>
        Effect.sync(() => {
          if (state !== "available") {
            return { _tag: state } as const;
          }
          if (job === null || job.jobId !== jobId) {
            return { _tag: "notFound" } as const;
          }
          job =
            job.status === "pending"
              ? { ...job, attempts: 1, startedAt: at, status: "running" }
              : {
                  ...job,
                  chunksIngested: 4,
                  documentsIngested: 1,
                  finishedAt: at,
                  status: "succeeded",
                };
          return { _tag: "available", job } as const;
        }),
      list: () =>
        Effect.sync(() => {
          if (state !== "available") {
            return { _tag: state } as const;
          }
          return {
            _tag: "available",
            canSync: true,
            sources: [
              job?.status === "succeeded"
                ? { ...source, chunkCount: 76, documentCount: 19 }
                : source,
              {
                ...source,
                chunkCount: 12,
                documentCount: 3,
                kind: "file",
                lastError: { at, message: "The import did not finish." },
                path: null,
                ref: null,
                repo: null,
                sourceId: "imported-notes",
                url: null,
              },
              {
                ...source,
                chunkCount: 0,
                documentCount: 0,
                lastSyncAt: null,
                path: null,
                repo: "example/missing-url",
                sourceId: "missing-url",
                url: null,
              },
            ],
          } as const;
        }),
      sync: (sourceId) =>
        Effect.sync(() => {
          if (state !== "available") {
            return { _tag: state } as const;
          }
          if (sourceId !== source.sourceId) {
            return { _tag: "notFound" } as const;
          }
          job = queued;
          return { _tag: "available", job } as const;
        }),
    };
  });
