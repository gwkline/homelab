import { Data, Schema } from "effect";

/**
 * Where a schema request stopped: "input" is a value a caller handed in that
 * does not fit its schema, "ledger" is the migration bookkeeping this build
 * cannot read. SQL failures stay on the driver's own typed error channel.
 */
export const KnowledgeSchemaErrorKindSchema = Schema.Literals([
  "input",
  "ledger",
]);
export type KnowledgeSchemaErrorKind =
  typeof KnowledgeSchemaErrorKindSchema.Type;

export class KnowledgeSchemaError extends Data.TaggedError(
  "KnowledgeSchemaError"
)<{
  readonly kind: KnowledgeSchemaErrorKind;
  readonly message: string;
}> {}

export const knowledgeSchemaError = (
  kind: KnowledgeSchemaErrorKind,
  message: string
): KnowledgeSchemaError => new KnowledgeSchemaError({ kind, message });
