import { Schema } from "effect";

// Bump on any boundary-, text-, or id-affecting change to this module.
export const CHUNKER_VERSION = "chunk-v1";

// Soft cap in characters (~300 tokens).
export const DEFAULT_MAX_CHARS = 1200;

// The three ways the ingest pipeline renders a document. The set is closed:
// a format outside it has no segmentation rule, so it fails the decode
// instead of silently falling back to plain text.
export const ChunkFormatSchema = Schema.Literals(["markdown", "code", "text"]);
export type ChunkFormat = typeof ChunkFormatSchema.Type;

// The namespace grammar the chunker has always accepted. Wider than the
// retrieval contract's namespace on purpose: citations may carry a source
// namespace the search contract would not admit as a query.
const ChunkNamespace = Schema.String.check(
  Schema.isPattern(/^[\w.-]{1,128}$/u)
);

const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

const ChunkId = Schema.String.check(Schema.isPattern(/^k_[0-9a-f]{32}$/u));

const LineNumber = Schema.Int.check(Schema.isGreaterThan(0));
const Offset = Schema.Natural;

// One document version as the chunker receives it. `format` is absent when
// the caller has no hint; the chunker then treats the content as plain text.
export const NormalizedDocumentVersionSchema = Schema.Struct({
  content: Schema.String,
  documentId: Schema.NonEmptyString,
  format: Schema.optionalKey(ChunkFormatSchema),
  namespace: ChunkNamespace,
  versionId: Schema.NonEmptyString,
});
export type NormalizedDocumentVersion =
  typeof NormalizedDocumentVersionSchema.Type;

// Caller overrides. `format` wins over the document's own when both are
// present; `maxChars` must be a positive integer, never a rounded fraction.
export const ChunkerOptionsSchema = Schema.Struct({
  format: Schema.optionalKey(ChunkFormatSchema),
  maxChars: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
});
export type ChunkerOptions = typeof ChunkerOptionsSchema.Type;

// A character range into the source. Code chunks also carry the rendered
// `L<first>-L<last>` label so a citation can name a line span without
// re-reading the file.
export const OffsetAnchorSchema = Schema.Struct({
  end: Offset,
  start: Offset,
  type: Schema.Literal("offset"),
  value: Schema.optionalKey(Schema.NonEmptyString),
});
export type OffsetAnchor = typeof OffsetAnchorSchema.Type;

// A heading anchor names the chain the chunk sits under; it has no offsets
// of its own and its value must name something.
export const HeadingAnchorSchema = Schema.Struct({
  type: Schema.Literal("heading"),
  value: Schema.NonEmptyString,
});
export type HeadingAnchor = typeof HeadingAnchorSchema.Type;

export const CitationAnchorSchema = Schema.Union([
  OffsetAnchorSchema,
  HeadingAnchorSchema,
]);
export type CitationAnchor = typeof CitationAnchorSchema.Type;

// The inputs a chunk id is derived from. `chunkerVersion` defaults to the
// current one, so a caller reprocessing under the same chunker re-derives
// the same id.
export const ChunkIdentitySchema = Schema.Struct({
  chunkerVersion: Schema.optionalKey(Schema.String),
  contentHash: Sha256Hex,
  documentId: Schema.NonEmptyString,
  idx: Offset,
});
export type ChunkIdentity = typeof ChunkIdentitySchema.Type;

// One chunk ready for storage and citation. Offsets are 0-based and
// end-exclusive; lines are 1-based and inclusive. `idx` is gapless because
// blank chunks are dropped before ids are assigned.
export const PreparedChunkSchema = Schema.Struct({
  anchors: Schema.Array(CitationAnchorSchema),
  chunkId: ChunkId,
  chunkerVersion: Schema.Literal(CHUNKER_VERSION),
  contentHash: Sha256Hex,
  documentId: Schema.NonEmptyString,
  endLine: LineNumber,
  endOffset: Offset,
  idx: Offset,
  namespace: ChunkNamespace,
  startLine: LineNumber,
  startOffset: Offset,
  text: Schema.NonEmptyString,
  versionId: Schema.NonEmptyString,
});
export type PreparedChunk = typeof PreparedChunkSchema.Type;
