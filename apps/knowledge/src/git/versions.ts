/**
 * The document-version half of the git source: turning each changed
 * document's version into an idempotent `document-version` ingest job.
 *
 * The job id and version id are derived from the document id and version, so
 * re-emitting a version collides at the queue's `ON CONFLICT DO NOTHING`
 * instead of duplicating work. The job payload also carries the rename and
 * previous-version lineage the sync recorded, so the pipeline can supersede
 * the old chunks without the store having to remember them.
 *
 * A document crossing into a job is decoded with `Schema`; a malformed one is
 * a typed `GitSourceError`, never a thrown error.
 */

import { Effect, Schema } from "effect";

import {
  ContentKindSchema,
  GIT_SOURCE_KIND,
  GitSourceDocumentSchema,
  gitSourceError,
} from "./sync.ts";
import type { GitSourceDocument, GitSourceError } from "./sync.ts";

/** The queue's job kind for a document version; the worker dispatches on it. */
export const GIT_INGEST_JOB_KIND = "document-version";

// The worker's identifier pattern for job ids and version ids. A document id
// that cannot satisfy it would be silently dropped by the queue, so it fails
// here instead.
const IngestIdSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u)
);

const ShaSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u));

const PositiveInteger = Schema.Int.check(Schema.isGreaterThan(0));

const LineRangeSchema = Schema.Struct({
  end: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  start: PositiveInteger,
});

const ProvenanceSchema = Schema.Struct({
  blobHash: ShaSchema,
  commitSha: ShaSchema,
  contentHash: Schema.NonEmptyString,
  firstCommitSha: ShaSchema,
  language: Schema.NullOr(Schema.String),
  lineRange: LineRangeSchema,
  path: Schema.NonEmptyString,
  previousBlobHash: Schema.NullOr(ShaSchema),
  previousContentHash: Schema.NullOr(Schema.NonEmptyString),
  ref: Schema.NonEmptyString,
  renamedFrom: Schema.NullOr(Schema.NonEmptyString),
  repositoryUrl: Schema.String,
});

/** The exact fields the pipeline's `parseDocumentVersionPayload` reads. */
export const GitIngestPayloadSchema = Schema.Struct({
  content: Schema.String,
  documentId: Schema.NonEmptyString,
  externalId: Schema.NonEmptyString,
  format: ContentKindSchema,
  namespace: Schema.NonEmptyString,
  provenance: ProvenanceSchema,
  source: Schema.Literal(GIT_SOURCE_KIND),
  title: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
  versionId: IngestIdSchema,
});
export type GitIngestPayload = typeof GitIngestPayloadSchema.Type;

export const GitIngestJobSchema = Schema.Struct({
  jobId: IngestIdSchema,
  kind: Schema.Literal(GIT_INGEST_JOB_KIND),
  payload: GitIngestPayloadSchema,
});
export type GitIngestJob = typeof GitIngestJobSchema.Type;

/** Deterministic, so a re-emitted version hits the queue's conflict clause. */
export const ingestJobIdFor = (document: {
  readonly documentId: string;
  readonly version: number;
}): string => `git-${document.documentId}-v${document.version}`;

export const ingestVersionIdFor = (document: {
  readonly documentId: string;
  readonly version: number;
}): string => `${document.documentId}-v${document.version}`;

/** The worker uses the commit for citations; the remaining provenance records the Git lineage. */
export const toIngestJobPayload = (
  document: GitSourceDocument
): GitIngestPayload => ({
  content: document.text,
  documentId: document.documentId,
  externalId: document.externalId,
  format: document.contentKind,
  namespace: document.namespace,
  provenance: {
    blobHash: document.blobHash,
    commitSha: document.commitSha,
    contentHash: document.contentHash,
    firstCommitSha: document.firstCommitSha,
    language: document.language,
    lineRange: document.lineRange,
    path: document.path,
    previousBlobHash: document.previousBlobHash,
    previousContentHash: document.previousContentHash,
    ref: document.ref,
    renamedFrom: document.renamedFrom,
    repositoryUrl: document.repositoryUrl,
  },
  source: document.source,
  title: document.title,
  url: document.url,
  versionId: ingestVersionIdFor(document),
});

export const buildIngestJob = (
  document: unknown
): Effect.Effect<GitIngestJob, GitSourceError> =>
  Effect.gen(function* build() {
    const decoded = yield* Schema.decodeUnknownEffect(GitSourceDocumentSchema)(
      document
    ).pipe(
      Effect.mapError(() =>
        gitSourceError("decode", "the git document did not decode")
      )
    );
    return yield* Schema.decodeUnknownEffect(GitIngestJobSchema)({
      jobId: ingestJobIdFor(decoded),
      kind: GIT_INGEST_JOB_KIND,
      payload: toIngestJobPayload(decoded),
    }).pipe(
      Effect.mapError(() =>
        gitSourceError(
          "config",
          `document id ${JSON.stringify(decoded.documentId)} is not usable as an ingest job id`
        )
      )
    );
  });
