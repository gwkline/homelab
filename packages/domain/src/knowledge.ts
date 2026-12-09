import { Schema } from "effect";

// The origins an ingested source can be registered under. The ingest API
// admits exactly these four; a source row naming anything else cannot be
// routed to an extractor, so it is a decode issue rather than a new case.
export const KnowledgeSourceKind = Schema.Literals([
  "github",
  "file",
  "url",
  "web",
]);
export type KnowledgeSourceKind = typeof KnowledgeSourceKind.Type;

// Retrieval labels a chunk's source with the wider set the corpus stores:
// a git sync, a note and the registered kinds all cite the same way. Keeping
// this separate from KnowledgeSourceKind stops a citation from needing a
// registered ingest source that does not exist.
export const KnowledgeSourceRefKind = Schema.Literals([
  "github",
  "file",
  "url",
  "web",
  "git",
  "note",
]);
export type KnowledgeSourceRefKind = typeof KnowledgeSourceRefKind.Type;

// The ingest queue's closed vocabulary. A job whose kind or state is outside
// these sets cannot be claimed or reported, so it fails to decode.
export const KnowledgeJobKind = Schema.Literals([
  "document",
  "document-version",
  "source_sync",
]);
export type KnowledgeJobKind = typeof KnowledgeJobKind.Type;

export const KnowledgeJobState = Schema.Literals([
  "pending",
  "running",
  "succeeded",
  "retryable",
  "dead",
]);
export type KnowledgeJobState = typeof KnowledgeJobState.Type;

// A search names the channels it actually served; bm25 is the fallback when
// no embedding model is configured, whatever mode the caller asked for.
export const KnowledgeRetrievalMode = Schema.Literals([
  "bm25",
  "vector",
  "hybrid",
]);
export type KnowledgeRetrievalMode = typeof KnowledgeRetrievalMode.Type;

// Superseded versions stay citable, deleted ones never reach search. The
// console still lists deleted versions in document history.
export const KnowledgeVersionStatus = Schema.Literals([
  "current",
  "superseded",
  "deleted",
]);
export type KnowledgeVersionStatus = typeof KnowledgeVersionStatus.Type;

// The namespace grammar the knowledge API accepts. It is deliberately
// narrower than the database's: lower-case, digits and hyphens only.
const KnowledgeNamespace = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u)
);

// Source and job ids are opaque, but they ride URLs and log lines, so the
// API refuses anything outside this grammar.
const KnowledgeRecordId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u)
);

// Hashes are lower-case sha256 digests, the corpus's content-addressed key.
const KnowledgeContentHash = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u)
);

// A 1-based rank: zero means the channel never ranked the row.
const KnowledgeRank = Schema.Int.check(Schema.isGreaterThan(0));

// ISO 8601, as the API returns it.
const KnowledgeTimestamp = Schema.String;

// A source offset is a 0-based, end-exclusive character range. A negative
// bound cannot locate text, so it is an issue rather than a clamp to zero.
const KnowledgeOffsetAnchor = Schema.Struct({
  end: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  start: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  type: Schema.Literal("offset"),
});

// A heading anchor cites the heading path the chunk sits under, so it has
// no offsets and its value must name something.
const KnowledgeHeadingAnchor = Schema.Struct({
  type: Schema.Literal("heading"),
  value: Schema.NonEmptyString,
});

// The two citation shapes the retrieval contract emits. A hit without at
// least one anchor is not citable and never reaches a citation list.
export const KnowledgeAnchor = Schema.Union([
  KnowledgeOffsetAnchor,
  KnowledgeHeadingAnchor,
]);
export type KnowledgeAnchor = typeof KnowledgeAnchor.Type;

// The stable source identity a chunk cites. path and url are absent when
// the source has no such concept, which is why they stay nullable.
export const KnowledgeSourceRef = Schema.Struct({
  kind: KnowledgeSourceRefKind,
  path: Schema.NullOr(Schema.String),
  // A citation may name a repository (owner/name), not only a registered
  // ingest source, so this is opaque rather than the ingest id grammar.
  sourceId: Schema.NonEmptyString,
  url: Schema.NullOr(Schema.String),
});
export type KnowledgeSourceRef = typeof KnowledgeSourceRef.Type;

// One immutable document version as search reports it. commit is null for
// sources without one, so absence never becomes an empty string.
export const KnowledgeDocumentVersion = Schema.Struct({
  commit: Schema.NullOr(Schema.String),
  createdAt: KnowledgeTimestamp,
  status: KnowledgeVersionStatus,
  versionId: Schema.NonEmptyString,
});
export type KnowledgeDocumentVersion = typeof KnowledgeDocumentVersion.Type;

// The ingestion event that produced a chunk. The event id is null for
// provenance recorded before the queue tracked one, so it stays absent.
export const KnowledgeProvenance = Schema.Struct({
  ingestedAt: KnowledgeTimestamp,
  ingestionEventId: Schema.NullOr(Schema.String),
});
export type KnowledgeProvenance = typeof KnowledgeProvenance.Type;

// The content and citation a ranked row carries. A chunk with no text or no
// anchor cannot be shown or cited, so both are required and non-empty.
const KnowledgeChunkFields = {
  anchors: Schema.NonEmptyArray(KnowledgeAnchor),
  chunkId: Schema.NonEmptyString,
  documentId: Schema.NonEmptyString,
  namespace: KnowledgeNamespace,
  provenance: KnowledgeProvenance,
  source: KnowledgeSourceRef,
  tags: Schema.Array(Schema.String),
  text: Schema.NonEmptyString,
  title: Schema.String,
  version: KnowledgeDocumentVersion,
} as const;

export const KnowledgeChunk = Schema.Struct(KnowledgeChunkFields);
export type KnowledgeChunk = typeof KnowledgeChunk.Type;

// Raw channel scores are not comparable across channels, so a hit keeps the
// 1-based rank beside each score. bm25 and vector are null when that channel
// did not rank the row; fused is always present.
export const KnowledgeChannelScore = Schema.Struct({
  rank: KnowledgeRank,
  score: Schema.Finite,
});
export type KnowledgeChannelScore = typeof KnowledgeChannelScore.Type;

export const KnowledgeHitScores = Schema.Struct({
  bm25: Schema.NullOr(KnowledgeChannelScore),
  fused: KnowledgeChannelScore,
  vector: Schema.NullOr(KnowledgeChannelScore),
});
export type KnowledgeHitScores = typeof KnowledgeHitScores.Type;

// A hit is one chunk plus the breakdown that ranked it. The two travel
// together so a result list can never show scores for another chunk.
export const KnowledgeHit = Schema.Struct({
  ...KnowledgeChunkFields,
  scores: KnowledgeHitScores,
});
export type KnowledgeHit = typeof KnowledgeHit.Type;

// The full search envelope. topK is the requested cap and totalCandidates
// is the fused pool before that cap, so the two explain a short result list
// instead of a page inventing a total.
export const KnowledgeSearchResponse = Schema.Struct({
  mode: KnowledgeRetrievalMode,
  namespace: KnowledgeNamespace,
  results: Schema.Array(KnowledgeHit),
  runId: Schema.String,
  topK: KnowledgeRank,
  totalCandidates: Schema.Natural,
});
export type KnowledgeSearchResponse = typeof KnowledgeSearchResponse.Type;

// The corpus's stable document identity. The version integer counts content
// changes, and the tombstone is null until deletion, so both are readings
// rather than defaults.
export const KnowledgeDocument = Schema.Struct({
  contentHash: KnowledgeContentHash,
  createdAt: KnowledgeTimestamp,
  deletedAt: Schema.NullOr(KnowledgeTimestamp),
  documentId: Schema.NonEmptyString,
  externalId: Schema.NonEmptyString,
  namespace: KnowledgeNamespace,
  source: KnowledgeSourceRefKind,
  title: Schema.NullOr(Schema.String),
  updatedAt: KnowledgeTimestamp,
  url: Schema.NullOr(Schema.String),
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type KnowledgeDocument = typeof KnowledgeDocument.Type;

// The job a source currently has in flight, if any. status is the queue's
// own state so the panel can branch on it rather than display prose.
export const KnowledgeSourceJob = Schema.Struct({
  jobId: KnowledgeRecordId,
  startedAt: Schema.NullOr(KnowledgeTimestamp),
  status: KnowledgeJobState,
});
export type KnowledgeSourceJob = typeof KnowledgeSourceJob.Type;

// The last dead job's error. at is null only when the job never started.
export const KnowledgeSourceError = Schema.Struct({
  at: Schema.NullOr(KnowledgeTimestamp),
  message: Schema.String,
});
export type KnowledgeSourceError = typeof KnowledgeSourceError.Type;

// A registered source with the ingestion health the explorer lists. Counts
// are readings from the store; zero is a real empty source, not a default.
export const KnowledgeSource = Schema.Struct({
  chunkCount: Schema.Natural,
  currentJob: Schema.NullOr(KnowledgeSourceJob),
  documentCount: Schema.Natural,
  kind: KnowledgeSourceKind,
  lastError: Schema.NullOr(KnowledgeSourceError),
  lastSyncAt: Schema.NullOr(KnowledgeTimestamp),
  namespace: KnowledgeNamespace,
  path: Schema.NullOr(Schema.String),
  ref: Schema.NullOr(Schema.String),
  repo: Schema.NullOr(Schema.String),
  sourceId: KnowledgeRecordId,
  url: Schema.NullOr(Schema.String),
});
export type KnowledgeSource = typeof KnowledgeSource.Type;

export const KnowledgeSourceList = Schema.Struct({
  sources: Schema.Array(KnowledgeSource),
});
export type KnowledgeSourceList = typeof KnowledgeSourceList.Type;

// One row of the ingest queue. Counts stay null until the worker reports
// them; a duplicate flag is present only on enqueue responses, where it says
// the idempotency key matched an existing job.
export const KnowledgeIngestJob = Schema.Struct({
  attempts: Schema.Natural,
  chunksIngested: Schema.NullOr(Schema.Natural),
  documentsIngested: Schema.NullOr(Schema.Natural),
  duplicate: Schema.optionalKey(Schema.Boolean),
  enqueuedAt: KnowledgeTimestamp,
  error: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(KnowledgeTimestamp),
  jobId: KnowledgeRecordId,
  kind: KnowledgeJobKind,
  maxAttempts: Schema.Int.check(Schema.isGreaterThan(0)),
  namespace: KnowledgeNamespace,
  priority: Schema.Int,
  provenance: Schema.NullOr(KnowledgeProvenance),
  sourceId: KnowledgeRecordId,
  startedAt: Schema.NullOr(KnowledgeTimestamp),
  status: KnowledgeJobState,
});
export type KnowledgeIngestJob = typeof KnowledgeIngestJob.Type;

// The panel polls a sync job and the ingest API answers with the same row,
// so one schema keeps the two views from drifting.
export const KnowledgeSyncJob = KnowledgeIngestJob;
export type KnowledgeSyncJob = KnowledgeIngestJob;
