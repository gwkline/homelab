import { Data, Schema } from "effect";

// The two boundaries a chunk request can fail at. A document that does not
// decode is the caller's content or identity being wrong; options that do
// not decode are a chunking policy the caller cannot apply. Keeping the two
// apart lets ingest report which side of the call to fix.
export const ChunkErrorKindSchema = Schema.Literals(["document", "options"]);
export type ChunkErrorKind = typeof ChunkErrorKindSchema.Type;

// The message is the schema formatter's rendering of the issue, which names
// the offending field. Nothing is thrown: callers receive this on the
// Effect failure channel.
export class ChunkError extends Data.TaggedError("ChunkError")<{
  readonly kind: ChunkErrorKind;
  readonly message: string;
}> {}

export const chunkError = (kind: ChunkErrorKind, message: string): ChunkError =>
  new ChunkError({ kind, message });
