import { Schema } from "effect";

import { CitationAnchorSchema } from "../chunk/index.ts";

// The namespace grammar the chunker, corpus and retrieval channels share.
// Keeping it here means a namespace that chunks under one rule is the same
// one the pipeline registers and writes.
export const INGEST_NAMESPACE_PATTERN = /^[\w.-]{1,128}$/u;

export const IngestStatusSchema = Schema.Literals(["ok", "partial"]);
export type IngestStatus = typeof IngestStatusSchema.Type;

export const IngestLogEventSchema = Schema.Literals([
  "chunked",
  "embedded",
  "persisted",
]);
export type IngestLogEvent = typeof IngestLogEventSchema.Type;

export interface IngestLogEntry {
  readonly event: IngestLogEvent;
  readonly [key: string]: string | number | boolean | null | IngestLogEvent;
}

/**
 * A normalized document version plus the source identity the document row
 * stores. `format` is a hint: absent means the chunker treats the content as
 * plain text.
 */
export const IngestDocumentVersionSchema = Schema.Struct({
  commit: Schema.optionalKey(Schema.NullOr(Schema.String)),
  content: Schema.String,
  documentId: Schema.NonEmptyString,
  externalId: Schema.NonEmptyString,
  format: Schema.optionalKey(Schema.Literals(["markdown", "code", "text"])),
  namespace: Schema.String.check(Schema.isPattern(INGEST_NAMESPACE_PATTERN)),
  source: Schema.NonEmptyString,
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  versionId: Schema.NonEmptyString,
});
export type IngestDocumentVersion = typeof IngestDocumentVersionSchema.Type;

export const FailedChunkSchema = Schema.Struct({
  chunkId: Schema.NonEmptyString,
  reason: Schema.NonEmptyString,
});
export type FailedChunk = typeof FailedChunkSchema.Type;

/**
 * What one pipeline run decided. `partial` means every chunk's text row was
 * persisted but at least one embedding is missing and awaits the backfill.
 */
export interface DocumentIngestOutcome {
  readonly chunkerVersion: string;
  readonly documentId: string;
  readonly embeddedCount: number;
  readonly failedChunks: readonly FailedChunk[];
  readonly jobId: string | null;
  readonly model: string;
  readonly namespace: string;
  readonly status: IngestStatus;
  readonly totalChunks: number;
  readonly versionId: string;
}

// PostgreSQL keeps `int4` a number, while the in-memory wire fake hands back
// its text form. The schema accepts either so a version reading is never
// invented or clamped.
const VersionNumber = Schema.Union([
  Schema.Int.check(Schema.isGreaterThan(0)),
  Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
]);

const OpaqueId = Schema.NonEmptyString;

const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const DocumentRowSchema = Schema.Struct({
  id: OpaqueId,
  version: VersionNumber,
});
export type DocumentRow = typeof DocumentRowSchema.Type;

export const DocumentIdRowSchema = Schema.Struct({ id: OpaqueId });
export type DocumentIdRow = typeof DocumentIdRowSchema.Type;

export const ClaimedVersionRowSchema = Schema.Struct({
  document_id: OpaqueId,
  id: OpaqueId,
  version: VersionNumber,
});
export type ClaimedVersionRow = typeof ClaimedVersionRowSchema.Type;

export const DocumentCurrentVersionInputSchema = Schema.Struct({
  externalId: Schema.NonEmptyString,
  namespace: Schema.String.check(Schema.isPattern(INGEST_NAMESPACE_PATTERN)),
  source: Schema.NonEmptyString,
});
export type DocumentCurrentVersionInput =
  typeof DocumentCurrentVersionInputSchema.Type;

export const DocumentVersionIdInputSchema = Schema.Struct({
  documentId: OpaqueId,
  version: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type DocumentVersionIdInput = typeof DocumentVersionIdInputSchema.Type;

export const SupersedeChunksInputSchema = Schema.Struct({
  documentId: OpaqueId,
  keepContentHashes: Schema.Array(Sha256Hex),
});
export type SupersedeChunksInput = typeof SupersedeChunksInputSchema.Type;

/**
 * One chunk row as the pipeline binds it. The embedding and its model move
 * together or not at all: a model tag without a vector would make retrieval
 * count a NULL row as embedded under that model.
 */
export const ChunkUpsertRowSchema = Schema.Struct({
  anchors: Schema.Array(CitationAnchorSchema),
  chunkId: OpaqueId,
  chunkerVersion: Schema.NonEmptyString,
  contentHash: Sha256Hex,
  documentId: OpaqueId,
  embedding: Schema.NullOr(Schema.Array(Schema.Finite)),
  embeddingModel: Schema.NullOr(Schema.NonEmptyString),
  idx: Schema.Natural,
  namespace: Schema.String.check(Schema.isPattern(INGEST_NAMESPACE_PATTERN)),
  text: Schema.NonEmptyString,
  versionId: OpaqueId,
}).check(
  Schema.makeFilter((row) =>
    (row.embedding === null) === (row.embeddingModel === null)
      ? []
      : [
          `chunk ${row.chunkId} must carry embedding and model together or neither`,
        ]
  )
);
export type ChunkUpsertRow = typeof ChunkUpsertRowSchema.Type;
