export {
  CHUNKER_VERSION,
  DEFAULT_MAX_CHARS,
  ChunkFormatSchema,
  ChunkerOptionsSchema,
  ChunkIdentitySchema,
  CitationAnchorSchema,
  HeadingAnchorSchema,
  NormalizedDocumentVersionSchema,
  OffsetAnchorSchema,
  PreparedChunkSchema,
} from "./schema.ts";
export type {
  ChunkFormat,
  ChunkerOptions,
  ChunkIdentity,
  CitationAnchor,
  HeadingAnchor,
  NormalizedDocumentVersion,
  OffsetAnchor,
  PreparedChunk,
} from "./schema.ts";
export { ChunkError, ChunkErrorKindSchema } from "./errors.ts";
export type { ChunkErrorKind } from "./errors.ts";
export { chunkDocumentVersion, deriveChunkId, sha256Hex } from "./chunk.ts";
export { firstMarkdownHeading } from "./layout.ts";
