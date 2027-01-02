// Storage contract for the ingestion queue: one Postgres `ingest_job` table
// claimed with `FOR UPDATE SKIP LOCKED` (ADR-002 D5). The memory store
// mirrors the semantics for tests and DB-less dev.
//
// Every shape crosses a store boundary, so each is a `Schema`: the queue and
// both backends decode inputs against the same definitions instead of
// trusting a hand-written type. The method signatures stay promise-shaped
// because the Postgres backend, the queue worker and the HTTP layer share
// this one interface; the backends decode with these schemas at their edges.

import { Data, Schema } from "effect";

// The job lifecycle. The set is closed: a state outside it has no transition
// the worker or the retention sweep can honour, so it fails the decode.
export const JobStateSchema = Schema.Literals([
  "pending",
  "running",
  "succeeded",
  "retryable",
  "dead",
]);
export type JobState = typeof JobStateSchema.Type;

// `document` jobs carry identity and fetch content; `document-version` jobs
// carry their own content; `source_sync` walks a registered source.
export const JobKindSchema = Schema.Literals([
  "document",
  "document-version",
  "source_sync",
]);
export type JobKind = typeof JobKindSchema.Type;

// A source kind selects the origin system, which decides how it is synced.
export const SourceKindSchema = Schema.Literals([
  "github",
  "file",
  "url",
  "web",
]);
export type SourceKind = typeof SourceKindSchema.Type;

// Provenance keeps the producing event's ISO-8601 string so the stored value
// is exactly what the source reported, not a re-encoded instant.
export const IngestProvenanceSchema = Schema.Struct({
  ingestedAt: Schema.String,
  ingestionEventId: Schema.NullOr(Schema.String),
});
export type IngestProvenance = typeof IngestProvenanceSchema.Type;

// A source row. A field that does not apply to a kind is null rather than a
// missing reading, so the list can show every column for every kind.
export const IngestSourceInputSchema = Schema.Struct({
  kind: SourceKindSchema,
  path: Schema.NullOr(Schema.String),
  ref: Schema.NullOr(Schema.String),
  repo: Schema.NullOr(Schema.String),
  sourceId: Schema.String,
  url: Schema.NullOr(Schema.String),
});
export type IngestSourceInput = typeof IngestSourceInputSchema.Type;

// The version identity a document carries: an id that bumps on change and an
// optional commit for repository sources.
export const IngestVersionSchema = Schema.Struct({
  commit: Schema.NullOr(Schema.String),
  versionId: Schema.String,
});
export type IngestVersion = typeof IngestVersionSchema.Type;

// One ingest event as the store receives it: the HTTP layer has already
// resolved defaults (idempotency key null, provenance filled), so absent and
// null must stay distinct here.
export const IngestRequestInputSchema = Schema.Struct({
  contentHash: Schema.String,
  externalId: Schema.String,
  idempotencyKey: Schema.NullOr(Schema.String),
  namespace: Schema.String,
  provenance: IngestProvenanceSchema,
  source: IngestSourceInputSchema,
  tags: Schema.Array(Schema.String),
  title: Schema.NullOr(Schema.String),
  version: IngestVersionSchema,
});
export type IngestRequestInput = typeof IngestRequestInputSchema.Type;

// A document job's payload: identity and provenance only, never content.
export const DocumentPayloadSchema = Schema.Struct({
  contentHash: Schema.String,
  externalId: Schema.String,
  namespace: Schema.String,
  provenance: IngestProvenanceSchema,
  source: IngestSourceInputSchema,
  tags: Schema.Array(Schema.String),
  title: Schema.NullOr(Schema.String),
  version: IngestVersionSchema,
});
export type DocumentPayload = typeof DocumentPayloadSchema.Type;

// A source-sync job carries only the source it walks.
export const SourceSyncPayloadSchema = Schema.Struct({
  source: IngestSourceInputSchema,
});
export type SourceSyncPayload = typeof SourceSyncPayloadSchema.Type;

/**
 * A document version with inline content, as emitted by git-source and
 * consumed by `parseDocumentVersionPayload`. Provenance is kept for audit,
 * never logged. `format`, `title` and `url` are absent when the source has
 * no hint, so the pipeline can choose its own defaults.
 */
export const DocumentVersionPayloadSchema = Schema.Struct({
  content: Schema.String,
  documentId: Schema.String,
  externalId: Schema.String,
  format: Schema.optionalKey(Schema.String),
  namespace: Schema.String,
  provenance: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  source: Schema.String,
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  versionId: Schema.String,
});
export type DocumentVersionPayload = typeof DocumentVersionPayloadSchema.Type;

export const DocumentJobPayloadSchema = Schema.Struct({
  document: DocumentPayloadSchema,
  kind: Schema.Literal("document"),
});
export const DocumentVersionJobPayloadSchema = Schema.Struct({
  documentVersion: DocumentVersionPayloadSchema,
  kind: Schema.Literal("document-version"),
});
export const SourceSyncJobPayloadSchema = Schema.Struct({
  kind: Schema.Literal("source_sync"),
  sync: SourceSyncPayloadSchema,
});

// The payload is discriminated by `kind`, so a claimed job can be narrowed
// without inspecting the shape of its body.
export const JobPayloadSchema = Schema.Union([
  DocumentJobPayloadSchema,
  DocumentVersionJobPayloadSchema,
  SourceSyncJobPayloadSchema,
]);
export type JobPayload = typeof JobPayloadSchema.Type;

// One job row as every caller sees it. `provenance` is resolved for document
// jobs and null otherwise, so a source-sync job is not given a fabricated one.
export const IngestJobRecordSchema = Schema.Struct({
  attempts: Schema.Natural,
  chunksIngested: Schema.NullOr(Schema.Natural),
  documentsIngested: Schema.NullOr(Schema.Natural),
  enqueuedAt: Schema.String,
  error: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
  idempotencyKey: Schema.String,
  jobId: Schema.String,
  kind: JobKindSchema,
  maxAttempts: Schema.Int.check(Schema.isGreaterThan(0)),
  namespace: Schema.String,
  priority: Schema.Int,
  provenance: Schema.NullOr(IngestProvenanceSchema),
  sourceId: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  status: JobStateSchema,
});
export type IngestJobRecord = typeof IngestJobRecordSchema.Type;

// A job claimed by a worker, with its payload and the attempt it is on.
export const ClaimedJobSchema = Schema.Struct({
  attempts: Schema.Natural,
  jobId: Schema.String,
  kind: JobKindSchema,
  maxAttempts: Schema.Int.check(Schema.isGreaterThan(0)),
  namespace: Schema.String,
  payload: JobPayloadSchema,
  sourceId: Schema.String,
  startedAt: Schema.String,
});
export type ClaimedJob = typeof ClaimedJobSchema.Type;

// `limit` is how many jobs a worker asks for; a non-positive ask claims
// nothing, which the queue answers with an empty list.
export const ClaimRequestSchema = Schema.Struct({
  limit: Schema.Natural,
  workerId: Schema.String,
});
export type ClaimRequest = typeof ClaimRequestSchema.Type;

// An enqueue answer: the job, and whether an existing idempotency key won.
export const EnqueueResultSchema = Schema.Struct({
  duplicate: Schema.Boolean,
  job: IngestJobRecordSchema,
});
export type EnqueueResult = typeof EnqueueResultSchema.Type;

// The panel's source view. `kind` and `currentJob.status` stay strings
// because a source row or an old job can report a value this queue no longer
// models; the panel shows it as-is instead of dropping the row.
export const SourceStatusSchema = Schema.Struct({
  chunkCount: Schema.Natural,
  currentJob: Schema.NullOr(
    Schema.Struct({
      jobId: Schema.String,
      startedAt: Schema.NullOr(Schema.String),
      status: Schema.String,
    })
  ),
  documentCount: Schema.Natural,
  kind: Schema.String,
  lastError: Schema.NullOr(
    Schema.Struct({
      at: Schema.NullOr(Schema.String),
      message: Schema.String,
    })
  ),
  lastSyncAt: Schema.NullOr(Schema.String),
  namespace: Schema.String,
  path: Schema.NullOr(Schema.String),
  ref: Schema.NullOr(Schema.String),
  repo: Schema.NullOr(Schema.String),
  sourceId: Schema.String,
  url: Schema.NullOr(Schema.String),
});
export type SourceStatus = typeof SourceStatusSchema.Type;

// What a run published; absent counts are impossible here, so both are
// non-negative integers rather than nullable.
export const JobOutcomeSchema = Schema.Struct({
  chunksIngested: Schema.Natural,
  documentsIngested: Schema.Natural,
});
export type JobOutcome = typeof JobOutcomeSchema.Type;

// The backing database failed or is unreachable; the services answer 503.
// The memory store never raises it, but it shares the class with Postgres so
// a caller's `instanceof` covers both backends.
export { StoreUnavailableError } from "../../src/shared/store-error.ts";

/**
 * A resync named a source that is not registered. It is a tagged error so a
 * caller can branch on `_tag` as well as `instanceof`, and its constructor
 * keeps the message-only shape the Postgres store and HTTP layer already use.
 */
export class SourceNotFoundError extends Data.TaggedError(
  "SourceNotFoundError"
)<{
  readonly message: string;
}> {
  constructor(message: string) {
    super({ message });
  }
}

export const DeleteSourceResultSchema = Schema.Struct({
  deleted: Schema.Literal(true),
  documentsTombstoned: Schema.Natural,
  sourceId: Schema.NonEmptyString,
});
export type DeleteSourceResult = typeof DeleteSourceResultSchema.Type;

/** Registry kind for a source first seen through one of its versions. */
export const sourceKindForVersion = (source: string): SourceKind => {
  if (source === "git") {
    return "github";
  }
  return source === "file" ? "file" : "url";
};

// One personal document submission, read from its `ingest_job` row.
export const BacklogItemSchema = Schema.Struct({
  attempts: Schema.Natural,
  contentHash: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  externalId: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
  jobId: Schema.String,
  sourceId: Schema.String,
  status: JobStateSchema,
  submittedAt: Schema.String,
});
export type BacklogItem = typeof BacklogItemSchema.Type;

export interface BacklogMetrics {
  readonly depth: number;
  readonly lastSuccessSeconds: number | null;
  readonly oldestOutstandingSeconds: number | null;
}

export interface BacklogFilter {
  readonly limit: number;
  readonly sourceId?: string;
  /** The corpus external id carried by the job, not the submitted path. */
  readonly externalId?: string;
  readonly status?: JobState;
}

export interface IngestStore {
  readonly backend: "memory" | "postgres";
  backlogMetrics: () => Promise<BacklogMetrics>;
  /**
   * Fail a claimed attempt. Returns `retryable` or `dead`, or null when the
   * claim was lost to stale recovery.
   */
  fail: (
    workerId: string,
    jobId: string,
    error: string,
    retryDelaySeconds: number
  ) => Promise<JobState | null>;
  /** Mark a claimed job succeeded. False when the claim was lost meanwhile. */
  complete: (
    workerId: string,
    jobId: string,
    outcome: JobOutcome
  ) => Promise<boolean>;
  /** Renew the lease on in-flight jobs owned by `workerId`. */
  heartbeat: (workerId: string, jobIds: string[]) => Promise<void>;
  /** Atomically claim up to `limit` claimable jobs for `workerId`. */
  claim: (request: ClaimRequest) => Promise<ClaimedJob[]>;
  /** Reset `running` jobs whose lease expired; dead-letter exhausted ones. */
  recoverStale: (leaseSeconds: number) => Promise<number>;
  /** Enqueue one document-ingest event; duplicate = an existing job matched the idempotency key. */
  enqueueIngest: (request: IngestRequestInput) => Promise<EnqueueResult>;
  /** Enqueue a source resync; a rejection carries SourceNotFoundError for unknown sources. */
  enqueueSourceSync: (
    sourceId: string,
    namespace?: string
  ) => Promise<EnqueueResult>;
  /**
   * Enqueue one inline-content document version. Idempotent on
   * (documentId, versionId, content), so a retried sync returns the original job.
   */
  enqueueDocumentVersion: (
    payload: DocumentVersionPayload,
    sourceId: string,
    options?: { requireRegisteredSource?: boolean }
  ) => Promise<EnqueueResult>;
  /** Read one registered source; null when the source id is unknown. */
  getSource: (
    sourceId: string
  ) => Promise<(IngestSourceInput & { namespace: string }) | null>;
  getJob: (jobId: string) => Promise<IngestJobRecord | null>;
  deleteSource: (
    sourceId: string,
    namespace?: string
  ) => Promise<DeleteSourceResult>;
  listSources: (namespace?: string) => Promise<SourceStatus[]>;
  /**
   * Tombstone live documents of a file source whose external ids are absent
   * from `externalIds`. GitHub sources use git sync for deletes instead.
   */
  applySourceInventory: (
    sourceId: string,
    namespace: string,
    externalIds: readonly string[]
  ) => Promise<{ kept: number; tombstoned: number }>;
  /** Personal backlog items, newest first. */
  listBacklog: (filter: BacklogFilter) => Promise<BacklogItem[]>;
  /**
   * Publish a version keyed by (namespace, source_id, external_id, version_id).
   * False when it already existed, which keeps stale-claim recovery from
   * double-publishing.
   */
  publishDocumentVersion: (
    payload: DocumentPayload,
    chunkCount: number
  ) => Promise<boolean>;
  /** Readiness probe; must throw (fast) when the backing store is unusable. */
  ping: () => Promise<void>;
  /**
   * Delete finished jobs older than `retentionDays`, keeping each source's
   * latest succeeded and dead job and every personal backlog item. Returns the number deleted.
   */
  pruneFinished: (retentionDays: number) => Promise<number>;
}
