import { Data, Schema } from "effect";

/**
 * Where the ingest pipeline stopped. Kinds stay distinct so a caller can tell
 * a document that does not fit its schema from a failed statement or a row
 * the database returned in a shape this build cannot read.
 *
 * `database` carries the driver's own retryable classification so a worker
 * can decide to retry the job without matching on a message.
 */
export const IngestErrorKindSchema = Schema.Literals([
  "chunk",
  "database",
  "document",
  "invariant",
  "row",
  "statement",
]);
export type IngestErrorKind = typeof IngestErrorKindSchema.Type;

export class IngestError extends Data.TaggedError("IngestError")<{
  readonly kind: IngestErrorKind;
  readonly message: string;
  readonly retryable: boolean;
}> {}

export const ingestError = (
  kind: IngestErrorKind,
  message: string,
  retryable = false
): IngestError => new IngestError({ kind, message, retryable });
