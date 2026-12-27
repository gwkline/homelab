/**
 * Ingest pipeline handler, routed by job kind:
 * - `document-version`: content is inline; chunk → embed → upsert.
 * - `document`: identity only; fetch by source kind (git blob or HTTP) and
 *   verify sha256 against `contentHash` so a stale event fails loudly.
 * - `source_sync`: `github` sources run an incremental git sync that enqueues
 *   one `document-version` job per change; other kinds have no crawler.
 *
 * Leases, retries, and dead-lettering live in worker.ts. Bodies never reach
 * logs. The handler is an Effect whose promise shape is the legacy adapter
 * the queue worker still calls; `parseDocumentVersionPayload` is the
 * synchronous edge the app and the older tests use.
 */

import { createHash } from "node:crypto";

import { Data, Effect, Result, Schema } from "effect";

import {
  chunkDocumentVersion,
  ChunkFormatSchema,
} from "../../src/chunk/index.ts";
import type { ChunkFormat } from "../../src/chunk/index.ts";
import {
  canonicalSourceUrl,
  classifyContent,
  GIT_SOURCE_KIND,
} from "../../src/git/sync.ts";
import type { GitLiveDocument } from "../../src/git/sync.ts";
import type { Logger } from "../../src/shared/log.ts";
import { BACKLOG_SOURCE_LABEL, latestBacklogItem } from "./backlog.ts";
import { readGitHubBlob } from "./git-fetch.ts";
import { syncGitSourceDocuments } from "./git-sync.ts";
import type { GitManifestStore } from "./git-sync.ts";
import { PERSONAL_NAMESPACE } from "./queue.ts";
import {
  DEFAULT_SOURCE_URL_PREFIXES,
  githubSyncRepositoryUrl,
  isAllowedSourceUrl,
  sourceUrlPrefixesFromEnv,
} from "./source-url.ts";
import type {
  ClaimedJob,
  DocumentPayload,
  DocumentVersionPayload,
  IngestSourceInput,
  IngestStore,
} from "./store.ts";
import type { JobHandler } from "./worker.ts";

/** sha256 hex of the extracted text. */
export const sha256Hex = (text: string): string =>
  createHash("sha256").update(text, "utf-8").digest("hex");

export const DEFAULT_MAX_CONTENT_BYTES = 1_048_576;
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

// Every reason the pipeline can refuse a job. The kinds stay distinct so the
// queue records a useful reason without parsing the message.
export const PipelineErrorKindSchema = Schema.Literals([
  "config",
  "fetch",
  "hash-mismatch",
  "kind",
  "payload",
  "sink",
  "source-kind",
  "source-url",
  "store",
  "sync",
  "too-large",
]);
export type PipelineErrorKind = typeof PipelineErrorKindSchema.Type;

export class PipelineError extends Data.TaggedError("PipelineError")<{
  readonly kind: PipelineErrorKind;
  readonly message: string;
}> {}

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));
const PositiveIntFromString = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isGreaterThan(0)
);

export const PipelineConfigSchema = Schema.Struct({
  /** Per-request timeout for url/web fetches. */
  fetchTimeoutMs: PositiveInt,
  /** Extracted-text cap for fetched content; larger bodies fail the job. */
  maxContentBytes: PositiveInt,
  /**
   * Prefixes every cloned or fetched URL must match. Checked again here
   * because stored sources predate the API check.
   */
  sourceUrlPrefixes: Schema.Array(Schema.String),
});
export type PipelineConfig = typeof PipelineConfigSchema.Type;

const decodeConfig = Schema.decodeUnknownSync(PipelineConfigSchema);
const decodePositiveIntFromString = Schema.decodeUnknownResult(
  PositiveIntFromString
);

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const asPipelineError = (
  kind: PipelineErrorKind,
  cause: unknown
): PipelineError =>
  cause instanceof PipelineError
    ? cause
    : new PipelineError({ kind, message: messageOf(cause) });

const positiveIntFromEnv = (
  env: Record<string, string | undefined>,
  name: string,
  fallback: number
): Effect.Effect<number, PipelineError> => {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") {
    return Effect.succeed(fallback);
  }
  return Effect.fromResult(
    Result.mapError(
      decodePositiveIntFromString(raw.trim()),
      () =>
        new PipelineError({
          kind: "config",
          message: `${name} must be a positive integer, got ${JSON.stringify(raw)}`,
        })
    )
  );
};

const decodeConfigEffect = (
  input: unknown
): Effect.Effect<PipelineConfig, PipelineError> =>
  Schema.decodeUnknownEffect(PipelineConfigSchema)(input).pipe(
    Effect.mapError(
      (issue) => new PipelineError({ kind: "config", message: issue.message })
    )
  );

// The settings, decoded once from their environment. A bad value is an issue
// at startup, never a silently truncated number.
export const pipelineConfig = (
  env: Record<string, string | undefined>
): Effect.Effect<PipelineConfig, PipelineError> =>
  Effect.gen(function* loadPipelineConfig() {
    const maxContentBytes = yield* positiveIntFromEnv(
      env,
      "KNOWLEDGE_INGEST_MAX_CONTENT_BYTES",
      DEFAULT_MAX_CONTENT_BYTES
    );
    const fetchTimeoutMs = yield* positiveIntFromEnv(
      env,
      "KNOWLEDGE_INGEST_FETCH_TIMEOUT_MS",
      DEFAULT_FETCH_TIMEOUT_MS
    );
    const sourceUrlPrefixes = yield* Effect.try({
      catch: (cause) =>
        new PipelineError({ kind: "config", message: messageOf(cause) }),
      try: () => sourceUrlPrefixesFromEnv(env),
    });
    return yield* decodeConfigEffect({
      fetchTimeoutMs,
      maxContentBytes,
      sourceUrlPrefixes,
    });
  });

// The entrypoint builds the handler synchronously today; this adapter runs the
// same Effect so the legacy edge cannot drift from the Schema path.
export const pipelineConfigFromEnv = (
  env: Record<string, string | undefined>
): PipelineConfig => Effect.runSync(pipelineConfig(env));

/** The normalized document the sink ingests. */
export interface PipelineDocument {
  commit?: string | null;
  content: string;
  documentId: string;
  externalId: string;
  format: ChunkFormat;
  namespace: string;
  /** Source kind label persisted on the document row, e.g. `"git"`. */
  source: string;
  title: string | null;
  url: string | null;
  versionId: string;
}

export const PipelineSinkOutcomeSchema = Schema.Struct({
  /** Chunks persisted (embedded or queued for the re-embed backfill). */
  chunks: Schema.Natural,
  status: Schema.Literals(["ok", "partial"]),
});
export type PipelineSinkOutcome = typeof PipelineSinkOutcomeSchema.Type;

/**
 * Persistence boundary: chunk → embed → upsert. Tombstoned documents stop
 * serving immediately; hard delete is a separate GC job (ADR-002 D10).
 */
export interface PipelineSink {
  /** Live git documents for a source, consulted on fresh-manifest replays. */
  listLiveDocuments?: (
    namespace: string,
    sourceId: string
  ) => Promise<readonly (string | GitLiveDocument)[]>;
  processDocumentVersion: (
    doc: PipelineDocument
  ) => Promise<PipelineSinkOutcome>;
  tombstoneDocument: (documentId: string) => Promise<void>;
}

export interface PipelineDeps {
  config?: PipelineConfig;
  fetchImpl?: typeof fetch;
  gitReadBlob?: typeof readGitHubBlob;
  /** Injectable git sync for tests; default is the real clone/fetch sync. */
  gitSync?: Parameters<typeof syncGitSourceDocuments>[0]["gitSync"];
  logger?: Logger;
  manifests: GitManifestStore;
  sink: PipelineSink;
  store: IngestStore;
}

// The untrusted payload carried by a `document-version` job. `format`, `title`
// and `url` are absent when the source has no hint, so absence and null stay
// distinct. Content, ids and namespace must name something.
export const PipelineDocumentVersionSchema = Schema.Struct({
  content: Schema.NonEmptyString,
  documentId: Schema.NonEmptyString,
  externalId: Schema.NonEmptyString,
  format: Schema.optional(ChunkFormatSchema),
  namespace: Schema.NonEmptyString,
  provenance: Schema.optional(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))
  ),
  source: Schema.NonEmptyString,
  title: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  versionId: Schema.NonEmptyString,
});
type DecodedDocumentVersion = typeof PipelineDocumentVersionSchema.Type;

export type ParsedDocumentVersion = Omit<DocumentVersionPayload, "format"> & {
  format?: ChunkFormat;
};

const decodeDocumentVersionPayload = Schema.decodeUnknownEffect(
  PipelineDocumentVersionSchema
);

const normalizeDocumentVersion = (
  decoded: DecodedDocumentVersion
): ParsedDocumentVersion => ({
  content: decoded.content,
  documentId: decoded.documentId,
  externalId: decoded.externalId,
  ...(decoded.format === undefined ? {} : { format: decoded.format }),
  namespace: decoded.namespace,
  // An absent provenance and an explicit null both mean "none recorded".
  provenance: decoded.provenance ?? null,
  source: decoded.source,
  ...(decoded.title === undefined ? {} : { title: decoded.title }),
  ...(decoded.url === undefined ? {} : { url: decoded.url }),
  versionId: decoded.versionId,
});

/** Validate a `document-version` payload, failing through the error channel. */
export const documentVersionPayload = (
  payload: unknown,
  jobId: string
): Effect.Effect<ParsedDocumentVersion, PipelineError> =>
  decodeDocumentVersionPayload(payload).pipe(
    Effect.mapError(
      (issue) =>
        new PipelineError({
          kind: "payload",
          message: `pipeline: job ${jobId} document-version payload is invalid: ${issue.message}`,
        })
    ),
    Effect.map(normalizeDocumentVersion)
  );

/** The synchronous edge the app and the older tests call. */
export const parseDocumentVersionPayload = (
  payload: unknown,
  jobId: string
): ParsedDocumentVersion =>
  Effect.runSync(documentVersionPayload(payload, jobId));

/** String field from provenance (git-source records `commitSha`/`ref`). */
const provenanceString = (
  payload: ParsedDocumentVersion,
  key: string
): string | null => {
  const value = payload.provenance?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
};

/** Map a document source label onto the ledger's source kinds. */
const ledgerSourceKind = (sourceLabel: string): IngestSourceInput["kind"] => {
  if (sourceLabel === "git") {
    return "github";
  }
  if (
    sourceLabel === "file" ||
    sourceLabel === "url" ||
    sourceLabel === "web"
  ) {
    return sourceLabel;
  }
  return "url";
};

const tooLarge = (bytes: number, cap: number): string =>
  `pipeline: fetched body is ${bytes}+ bytes, above the ${cap} byte cap`;

interface CappedRead {
  readonly body: Uint8Array;
  /** The size that exceeded the cap, or null when the body fit. */
  readonly overBy: number | null;
}

/** Reads at most `cap` bytes, cancelling the stream as soon as it runs over. */
const readCapped = (
  response: Response,
  cap: number
): Effect.Effect<CappedRead, PipelineError> =>
  Effect.tryPromise({
    catch: (cause) => asPipelineError("fetch", cause),
    try: async (): Promise<CappedRead> => {
      const header = response.headers.get("content-length");
      const declared = header === null ? null : Number(header);
      if (declared !== null && Number.isFinite(declared) && declared > cap) {
        await response.body?.cancel();
        return { body: new Uint8Array(), overBy: declared };
      }
      if (response.body === null) {
        return { body: new Uint8Array(), overBy: null };
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      // Returning from the loop closes the iterator, which cancels the stream.
      for await (const chunk of response.body) {
        total += chunk.byteLength;
        if (total > cap) {
          return { body: new Uint8Array(), overBy: total };
        }
        chunks.push(chunk);
      }
      return { body: Buffer.concat(chunks, total), overBy: null };
    },
  });

/** Fetch url/web content, capped at `maxContentBytes`; the caller verifies the hash. */
const fetchText = (
  url: string,
  config: PipelineConfig,
  fetchImpl: typeof fetch
): Effect.Effect<string, PipelineError> =>
  Effect.gen(function* fetchTextContent() {
    const response = yield* Effect.tryPromise({
      catch: (cause) =>
        new PipelineError({
          kind: "fetch",
          message: `pipeline: fetch failed: ${messageOf(cause)}`,
        }),
      try: () =>
        fetchImpl(url, {
          headers: { accept: "text/plain;q=0.9, text/*;q=0.8, */*;q=0.5" },
          redirect: "follow",
          signal: AbortSignal.timeout(config.fetchTimeoutMs),
        }),
    });
    if (!response.ok) {
      return yield* new PipelineError({
        kind: "fetch",
        message: `pipeline: fetch returned HTTP ${response.status}`,
      });
    }
    const read = yield* readCapped(response, config.maxContentBytes);
    if (read.overBy !== null) {
      return yield* new PipelineError({
        kind: "too-large",
        message: tooLarge(read.overBy, config.maxContentBytes),
      });
    }
    return new TextDecoder("utf-8").decode(read.body);
  });

const formatFor = (pathish: string): ChunkFormat =>
  classifyContent(pathish).contentKind;

interface IngestResult {
  chunksIngested: number;
  documentsIngested: number;
}

const githubDocumentUrl = (
  url: string | null,
  commit: string | null,
  path: string
): Effect.Effect<string | null, PipelineError> =>
  url !== null &&
  /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/iu.test(url) &&
  commit !== null &&
  /^[a-f0-9]{7,64}$/iu.test(commit)
    ? canonicalSourceUrl(url.replace(/\/$/u, ""), commit, path).pipe(
        Effect.mapError((cause) => asPipelineError("fetch", cause))
      )
    : Effect.succeed(url);

export const createPipelineHandler = (deps: PipelineDeps): JobHandler => {
  const config = decodeConfig(
    deps.config ?? {
      fetchTimeoutMs: DEFAULT_FETCH_TIMEOUT_MS,
      maxContentBytes: DEFAULT_MAX_CONTENT_BYTES,
      sourceUrlPrefixes: [...DEFAULT_SOURCE_URL_PREFIXES],
    }
  );
  const fetchImpl = deps.fetchImpl ?? fetch;
  const gitReadBlob = deps.gitReadBlob ?? readGitHubBlob;
  const log = deps.logger;
  const allowedUrl = (
    url: string,
    jobId: string
  ): Effect.Effect<string, PipelineError> =>
    isAllowedSourceUrl(url, config.sourceUrlPrefixes)
      ? Effect.succeed(url)
      : Effect.fail(
          new PipelineError({
            kind: "source-url",
            message: `pipeline: job ${jobId} source url is not under an allowed https prefix`,
          })
        );

  const ingest = (
    doc: PipelineDocument,
    job: ClaimedJob,
    ledger: DocumentPayload
  ): Effect.Effect<IngestResult, PipelineError> =>
    Effect.gen(function* ingestDocument() {
      const outcome = yield* Effect.tryPromise({
        catch: (cause) => asPipelineError("sink", cause),
        try: () => deps.sink.processDocumentVersion(doc),
      });
      const decoded = yield* Schema.decodeUnknownEffect(
        PipelineSinkOutcomeSchema
      )(outcome).pipe(
        Effect.mapError(
          (issue) =>
            new PipelineError({
              kind: "sink",
              message: `pipeline: sink outcome is invalid: ${issue.message}`,
            })
        )
      );
      yield* Effect.tryPromise({
        catch: (cause) => asPipelineError("store", cause),
        try: () => deps.store.publishDocumentVersion(ledger, decoded.chunks),
      });
      if (log !== undefined) {
        yield* Effect.sync(() => {
          log.info("pipeline ingested", {
            chunks: decoded.chunks,
            documentId: doc.documentId,
            jobId: job.jobId,
            kind: job.kind,
            namespace: doc.namespace,
            status: decoded.status,
            versionId: doc.versionId,
          });
        });
      }
      return { chunksIngested: decoded.chunks, documentsIngested: 1 };
    });

  const handleDocumentVersion = (
    job: ClaimedJob
  ): Effect.Effect<IngestResult, PipelineError> =>
    Effect.gen(function* handleVersion() {
      if (job.payload.kind !== "document-version") {
        return yield* new PipelineError({
          kind: "kind",
          message: "pipeline: expected a document-version payload",
        });
      }
      const payload = yield* documentVersionPayload(
        job.payload.documentVersion,
        job.jobId
      );
      // A retry can outlive a newer submission; applying it would roll the
      // document back.
      const backlog =
        payload.source === BACKLOG_SOURCE_LABEL &&
        payload.namespace === PERSONAL_NAMESPACE;
      // Deleting a source leaves its running jobs, so they undo their own
      // write.
      const dropIfSourceDeleted = Effect.gen(function* dropDeleted() {
        const source = yield* Effect.tryPromise({
          catch: (cause) => asPipelineError("store", cause),
          try: () => deps.store.getSource(job.sourceId),
        });
        if (source !== null) {
          return false;
        }
        yield* Effect.tryPromise({
          catch: (cause) => asPipelineError("sink", cause),
          try: () => deps.sink.tombstoneDocument(payload.documentId),
        });
        return true;
      });
      if (backlog) {
        if (yield* dropIfSourceDeleted) {
          return { chunksIngested: 0, documentsIngested: 0 };
        }
        const latest = yield* Effect.tryPromise({
          catch: (cause) => asPipelineError("store", cause),
          try: () =>
            latestBacklogItem(deps.store, job.sourceId, payload.externalId),
        });
        if (latest !== undefined && latest.jobId !== job.jobId) {
          return { chunksIngested: 0, documentsIngested: 0 };
        }
      }
      const commit = provenanceString(payload, "commitSha");
      const doc: PipelineDocument = {
        commit,
        content: payload.content,
        documentId: payload.documentId,
        externalId: payload.externalId,
        format:
          payload.format === undefined
            ? formatFor(payload.externalId)
            : payload.format,
        namespace: payload.namespace,
        source: payload.source,
        title: payload.title ?? null,
        url: payload.url ?? null,
        versionId: payload.versionId,
      };
      const result = yield* ingest(doc, job, {
        contentHash: sha256Hex(payload.content),
        externalId: payload.externalId,
        namespace: payload.namespace,
        provenance: {
          ingestedAt: new Date().toISOString(),
          ingestionEventId: job.jobId,
        },
        source: {
          kind: ledgerSourceKind(payload.source),
          path: payload.externalId,
          ref: provenanceString(payload, "ref"),
          repo: null,
          sourceId: job.sourceId,
          url: payload.url ?? null,
        },
        tags: [],
        title: payload.title ?? null,
        version: {
          commit,
          versionId: payload.versionId,
        },
      });
      if (backlog && (yield* dropIfSourceDeleted)) {
        return { chunksIngested: 0, documentsIngested: 0 };
      }
      return result;
    });

  const handleDocument = (
    job: ClaimedJob
  ): Effect.Effect<IngestResult, PipelineError> =>
    Effect.gen(function* handleFetch() {
      if (job.payload.kind !== "document") {
        return yield* new PipelineError({
          kind: "kind",
          message: "pipeline: expected a document payload",
        });
      }
      const payload = job.payload.document;
      const { source } = payload;
      let content: string;
      let documentId: string;
      let resolvedUrl: string | null = source.url;
      if (source.kind === "github") {
        const path = source.path ?? payload.externalId;
        const repositoryUrl =
          source.url ??
          (source.repo === null ? null : `https://github.com/${source.repo}`);
        const checkedUrl =
          repositoryUrl === null
            ? null
            : yield* allowedUrl(repositoryUrl, job.jobId);
        const blob = yield* Effect.tryPromise({
          catch: (cause) => asPipelineError("fetch", cause),
          try: () =>
            gitReadBlob({
              maxBlobBytes: config.maxContentBytes,
              namespace: payload.namespace,
              path,
              ref: source.ref ?? "main",
              repo: null,
              repositoryUrl: checkedUrl,
            }),
        });
        ({ documentId, text: content } = blob);
        resolvedUrl = yield* githubDocumentUrl(
          checkedUrl,
          payload.version.commit,
          path
        );
      } else if (source.kind === "url" || source.kind === "web") {
        const { url } = source;
        if (url === null) {
          return yield* new PipelineError({
            kind: "source-url",
            message: `pipeline: job ${job.jobId} url source has no url to fetch`,
          });
        }
        const checkedUrl = yield* allowedUrl(url, job.jobId);
        content = yield* fetchText(checkedUrl, config, fetchImpl);
        documentId = `doc_${sha256Hex(
          `${payload.namespace}|${source.sourceId}|${payload.externalId}`
        ).slice(0, 40)}`;
      } else {
        return yield* new PipelineError({
          kind: "source-kind",
          message: `pipeline: source kind ${source.kind} requires a mounted filesystem; route the document through a git or url source instead`,
        });
      }
      const contentHash = sha256Hex(content);
      if (contentHash !== payload.contentHash) {
        return yield* new PipelineError({
          kind: "hash-mismatch",
          message: `pipeline: content hash mismatch for ${payload.externalId}: event says ${payload.contentHash.slice(0, 12)}, source now ${contentHash.slice(0, 12)} — the event is stale; the next source sync picks up the new version`,
        });
      }
      const doc: PipelineDocument = {
        commit: payload.version.commit,
        content,
        documentId,
        externalId: payload.externalId,
        format: formatFor(source.path ?? payload.externalId),
        namespace: payload.namespace,
        source: source.kind === "github" ? "git" : "url",
        title: payload.title,
        url: resolvedUrl,
        versionId: payload.version.versionId,
      };
      return yield* ingest(doc, job, payload);
    });

  const handleSourceSync = (
    job: ClaimedJob
  ): Effect.Effect<IngestResult, PipelineError> =>
    Effect.gen(function* handleSync() {
      if (job.payload.kind !== "source_sync") {
        return yield* new PipelineError({
          kind: "kind",
          message: "pipeline: expected a source_sync payload",
        });
      }
      const { source } = job.payload.sync;
      if (source.kind !== "github") {
        // Only git sources have a crawler; others ingest via explicit events.
        if (log !== undefined) {
          yield* Effect.sync(() => {
            log.info("pipeline sync skipped (no crawler for source kind)", {
              jobId: job.jobId,
              kind: source.kind,
              sourceId: source.sourceId,
            });
          });
        }
        return { chunksIngested: 0, documentsIngested: 0 };
      }
      const repositoryUrl = githubSyncRepositoryUrl(source);
      const checkedUrl =
        repositoryUrl === null
          ? null
          : yield* allowedUrl(repositoryUrl, job.jobId);
      const report = yield* Effect.tryPromise({
        catch: (cause) =>
          new PipelineError({
            kind: "sync",
            message: `pipeline: git sync failed for ${source.sourceId}: ${messageOf(cause)}`,
          }),
        try: () =>
          syncGitSourceDocuments({
            config: {
              namespace: job.namespace,
              ref: source.ref ?? "main",
              repositoryUrl: checkedUrl,
            },
            ...(deps.gitSync === undefined ? {} : { gitSync: deps.gitSync }),
            manifests: deps.manifests,
            sink: deps.sink,
            sourceId: source.sourceId,
            store: deps.store,
          }),
      });
      if (log !== undefined) {
        yield* Effect.sync(() => {
          log.info("pipeline git sync complete", {
            added: report.added,
            deleted: report.deleted,
            jobId: job.jobId,
            modified: report.modified,
            renamed: report.renamed,
            skippedBinary: report.skippedBinary,
            skippedEmpty: report.skippedEmpty,
            skippedSecret: report.skippedSecret,
            skippedTooLarge: report.skippedTooLarge,
            sourceId: source.sourceId,
            unchanged: report.unchanged,
          });
        });
      }
      return {
        chunksIngested: 0,
        documentsIngested: report.added + report.modified + report.renamed,
      };
    });

  const handle = (
    job: ClaimedJob
  ): Effect.Effect<IngestResult, PipelineError> => {
    switch (job.kind) {
      case "document": {
        return handleDocument(job);
      }
      case "document-version": {
        return handleDocumentVersion(job);
      }
      case "source_sync": {
        return handleSourceSync(job);
      }
      default: {
        return Effect.fail(
          new PipelineError({
            kind: "kind",
            message: `pipeline: cannot process job kind ${String(job.kind)}`,
          })
        );
      }
    }
  };

  // The queue worker's handler is promise-shaped; this adapter is the only
  // place the Effect's typed error becomes a rejection.
  return (job) => Effect.runPromise(handle(job));
};

/**
 * In-memory sink for DB-less dev. Uses the real chunker so counts are honest,
 * and is idempotent on version identity like the pg sink.
 */
export const createMemoryPipelineSink = (
  options: { maxChars?: number } = {}
): PipelineSink & {
  documents: Map<string, PipelineDocument>;
  tombstoned: string[];
} => {
  const documents = new Map<string, PipelineDocument>();
  const tombstoned: string[] = [];
  const tombstonedIds = new Set<string>();
  return {
    documents,
    listLiveDocuments: (namespace) => {
      const live = new Map<string, GitLiveDocument>();
      for (const doc of documents.values()) {
        if (
          doc.namespace === namespace &&
          doc.source === GIT_SOURCE_KIND &&
          doc.url !== null &&
          !tombstonedIds.has(doc.documentId)
        ) {
          live.set(doc.documentId, {
            documentId: doc.documentId,
            externalId: doc.externalId,
          });
        }
      }
      return Promise.resolve(
        [...live.values()].toSorted((a, b) =>
          a.externalId === b.externalId
            ? a.documentId.localeCompare(b.documentId)
            : a.externalId.localeCompare(b.externalId)
        )
      );
    },
    processDocumentVersion: (doc) => {
      const key = `${doc.namespace}|${doc.source}|${doc.externalId}|${doc.versionId}`;
      const existed = documents.has(key);
      documents.set(key, doc);
      tombstonedIds.delete(doc.documentId);
      if (existed) {
        return Promise.resolve({ chunks: 0, status: "ok" });
      }
      const chunks = Effect.runSync(
        chunkDocumentVersion(
          {
            content: doc.content,
            documentId: doc.documentId,
            format: doc.format,
            namespace: doc.namespace,
            versionId: doc.versionId,
          },
          options.maxChars === undefined ? {} : { maxChars: options.maxChars }
        )
      );
      return Promise.resolve({ chunks: chunks.length, status: "ok" });
    },
    tombstoneDocument: (documentId) => {
      tombstoned.push(documentId);
      tombstonedIds.add(documentId);
      return Promise.resolve();
    },
    tombstoned,
  };
};
