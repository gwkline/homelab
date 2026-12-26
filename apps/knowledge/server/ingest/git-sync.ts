/**
 * Sync adapter for `github` source_sync jobs. Each changed document becomes
 * its own idempotent `document-version` job so chunk/embed/persist retry
 * independently; deletions tombstone through the sink immediately, and the
 * manifest keeps incremental syncs to changed blobs only.
 */

import { Data, Effect, Schema } from "effect";

import {
  GitRepositoryLive,
  syncGitRepository,
} from "../../src/git/repository.ts";
import { gitSourceError } from "../../src/git/sync.ts";
import type {
  GitSourceConfig,
  GitSourceManifest,
  GitSourceStore,
  GitSyncReport,
} from "../../src/git/sync.ts";
import { buildIngestJob } from "../../src/git/versions.ts";
import type { PipelineSink } from "./pipeline-worker.ts";
import type { IngestStore } from "./store.ts";
import { DocumentVersionPayloadSchema } from "./store.ts";

// The ways the adapter can fail before git runs: a source with no repository
// URL, or a payload that does not match the queue's contract.
export const GitSyncErrorKindSchema = Schema.Literals(["config", "decode"]);
export type GitSyncErrorKind = typeof GitSyncErrorKindSchema.Type;

export class GitSyncError extends Data.TaggedError("GitSyncError")<{
  readonly kind: GitSyncErrorKind;
  readonly message: string;
}> {}

export const gitSyncError = (
  kind: GitSyncErrorKind,
  message: string
): GitSyncError => new GitSyncError({ kind, message });

export interface GitSyncDeps {
  config: Pick<GitSourceConfig, "namespace" | "ref"> & {
    repositoryUrl: string | null;
  };
  /** Injectable sync for tests; default opens the repo and syncs for real. */
  gitSync?: (
    store: GitSourceStore,
    config: GitSourceConfig
  ) => Promise<GitSyncReport>;
  manifests: GitManifestStore;
  sink: PipelineSink;
  /** Registered source identity (job bookkeeping + ledger source_id). */
  sourceId: string;
  store: IngestStore;
}

/** Last synced commit plus the path → blob-hash map for incremental syncs. */
export interface GitManifestStore {
  loadManifest: (sourceKey: string) => Promise<GitSourceManifest>;
  saveManifest: (manifest: GitSourceManifest) => Promise<void>;
}

/** In-memory manifest store; unknown keys load as an empty manifest. */
export const createMemoryManifestStore = (): GitManifestStore & {
  manifests: Map<string, GitSourceManifest>;
} => {
  const manifests = new Map<string, GitSourceManifest>();
  return {
    loadManifest: (sourceKey) =>
      Promise.resolve(
        manifests.get(sourceKey) ?? { commitSha: null, entries: {}, sourceKey }
      ),
    manifests,
    saveManifest: (manifest) => {
      manifests.set(manifest.sourceKey, manifest);
      return Promise.resolve();
    },
  };
};

const decodePayload = Schema.decodeUnknownEffect(DocumentVersionPayloadSchema);

const storeFailure = (cause: unknown) =>
  gitSourceError(
    "store",
    cause instanceof Error ? cause.message : String(cause)
  );

/** Run one git-source sync, bridging its output onto the queue and sink. */
export const syncGitSourceDocuments = async (
  deps: GitSyncDeps
): Promise<GitSyncReport> => {
  const repositoryUrl =
    deps.config.repositoryUrl !== null &&
    deps.config.repositoryUrl.trim() !== ""
      ? deps.config.repositoryUrl
      : null;
  if (repositoryUrl === null) {
    throw gitSyncError(
      "config",
      "git-sync: source has no repository URL to sync"
    );
  }
  const { listLiveDocuments } = deps.sink;
  const gitSourceStore: GitSourceStore = {
    ...(listLiveDocuments === undefined
      ? {}
      : {
          listLiveExternalIds: (namespace) =>
            Effect.tryPromise({
              catch: storeFailure,
              try: () =>
                listLiveDocuments.call(deps.sink, namespace, deps.sourceId),
            }),
        }),
    loadManifest: (sourceKey) =>
      Effect.tryPromise({
        catch: storeFailure,
        try: () => deps.manifests.loadManifest(sourceKey),
      }),
    saveManifest: (manifest) =>
      Effect.tryPromise({
        catch: storeFailure,
        try: () => deps.manifests.saveManifest(manifest),
      }),
    tombstoneDocument: (tombstone) =>
      Effect.tryPromise({
        catch: storeFailure,
        try: () => deps.sink.tombstoneDocument(tombstone.documentId),
      }).pipe(Effect.asVoid),
    upsertDocument: Effect.fnUntraced(function* upsert(document) {
      const job = yield* buildIngestJob(document);
      // The queue decodes a `document-version` payload on the way in; decode
      // it here first so a malformed payload is this adapter's typed error
      // rather than a cast the type system cannot check.
      const payload = yield* decodePayload(job.payload).pipe(
        Effect.mapError(() =>
          gitSourceError(
            "decode",
            `git-sync: document ${JSON.stringify(document.documentId)} produced a payload the queue cannot read`
          )
        )
      );
      yield* Effect.tryPromise({
        catch: storeFailure,
        try: () =>
          deps.store.enqueueDocumentVersion(payload, deps.sourceId, {
            requireRegisteredSource: true,
          }),
      });
    }),
  };
  const config = {
    namespace: deps.config.namespace,
    ref: deps.config.ref,
    repositoryUrl,
  };
  return deps.gitSync === undefined
    ? await Effect.runPromise(
        syncGitRepository(gitSourceStore, config).pipe(
          Effect.provide(GitRepositoryLive)
        )
      )
    : await deps.gitSync(gitSourceStore, config);
};
