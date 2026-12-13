export { IngestError, IngestErrorKindSchema, ingestError } from "./errors.ts";
export type { IngestErrorKind } from "./errors.ts";
export { processDocumentVersion } from "./pipeline.ts";
export type { IngestRunOptions } from "./pipeline.ts";
export {
  buildChunkUpsertQuery,
  buildDocumentCurrentVersionQuery,
  buildDocumentVersionIdQuery,
  buildSupersedeChunksQuery,
} from "./queries.ts";
export {
  ChunkUpsertRowSchema,
  DocumentCurrentVersionInputSchema,
  DocumentIdRowSchema,
  DocumentRowSchema,
  DocumentVersionIdInputSchema,
  FailedChunkSchema,
  INGEST_NAMESPACE_PATTERN,
  IngestDocumentVersionSchema,
  IngestLogEventSchema,
  IngestStatusSchema,
  SupersedeChunksInputSchema,
} from "./schema.ts";
export type {
  ChunkUpsertRow,
  DocumentIngestOutcome,
  DocumentRow,
  FailedChunk,
  IngestDocumentVersion,
  IngestLogEntry,
  IngestLogEvent,
  IngestStatus,
} from "./schema.ts";
export type { ClaimedVersionRow, DocumentIdRow } from "./schema.ts";
