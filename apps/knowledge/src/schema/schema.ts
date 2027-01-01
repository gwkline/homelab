import { Schema } from "effect";

/**
 * The namespace grammar the corpus, queue and retrieval channels share. It is
 * a regex as well as a schema because callers that already hold a string still
 * need a cheap check without building a decoder.
 */
export const KNOWLEDGE_NAMESPACE_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/u;

const NonEmptyText = Schema.NonEmptyString;

// Ids are opaque TEXT to every consumer, so the schema only constrains what
// makes a value usable as a key: present and short enough to index.
const OpaqueId = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(512)
);

const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

const VersionNumber = Schema.Int.check(Schema.isGreaterThan(0));
const ChunkIndex = Schema.Natural;

const Namespace = Schema.String.check(
  Schema.isPattern(KNOWLEDGE_NAMESPACE_PATTERN)
);

/**
 * The corpus namespace registry. `document` and `chunks` reference it, so
 * ingest registers a namespace before it writes either.
 */
export const NamespaceRegistrationSchema = Schema.Struct({
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  namespace: Namespace,
});
export type NamespaceRegistrationInput =
  typeof NamespaceRegistrationSchema.Type;

/**
 * A document's stable source identity and current content hash. An unchanged
 * hash makes the upsert a no-op, which is the idempotency signal ingest
 * branches on.
 */
export const DocumentUpsertSchema = Schema.Struct({
  contentHash: Sha256Hex,
  externalId: NonEmptyText,
  id: OpaqueId,
  namespace: Namespace,
  source: NonEmptyText,
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type DocumentUpsertInput = typeof DocumentUpsertSchema.Type;

/**
 * One append-only version row. `(document_id, version)` is unique, so a retry
 * with a fresh id is still a no-op.
 */
export const DocumentVersionSchema = Schema.Struct({
  commit: Schema.optionalKey(Schema.NullOr(Schema.String)),
  contentHash: Sha256Hex,
  documentId: OpaqueId,
  id: OpaqueId,
  version: VersionNumber,
});
export type DocumentVersionInput = typeof DocumentVersionSchema.Type;

/**
 * A version row whose deterministic id is already claimed by another version
 * of the same document. The row is new, so it is recorded under a generated
 * id instead of failing the transaction.
 */
export const DocumentVersionGeneratedSchema = Schema.Struct({
  commit: Schema.optionalKey(Schema.NullOr(Schema.String)),
  contentHash: Sha256Hex,
  documentId: OpaqueId,
  version: VersionNumber,
});
export type DocumentVersionGeneratedInput =
  typeof DocumentVersionGeneratedSchema.Type;

/**
 * One chunk ready for storage. `embedding` is deliberately absent: an
 * unchanged chunk keeps the vector it already has.
 */
export const ChunkUpsertSchema = Schema.Struct({
  anchors: Schema.Array(Schema.Unknown),
  chunkId: OpaqueId,
  chunkerVersion: NonEmptyText,
  contentHash: Sha256Hex,
  documentId: OpaqueId,
  idx: ChunkIndex,
  namespace: Namespace,
  text: NonEmptyText,
  versionId: OpaqueId,
});
export type ChunkUpsertInput = typeof ChunkUpsertSchema.Type;

/** An id alone is the whole request for the documents and chunks that take one. */
export const DocumentIdSchema = OpaqueId;
export type DocumentIdInput = typeof DocumentIdSchema.Type;

/**
 * The migration names this build knows. A migration's name is recorded beside
 * its id, and the closed set makes a renamed or mistyped entry a schema error.
 */
export const KnowledgeMigrationNameSchema = Schema.Literals([
  "knowledge-core",
  "retag-fake-embeddings",
  "drop-finished-job-content",
  "document-version-commit",
  "document-version-commit-from-url",
  "tombstone-personal-tooling",
]);
export type KnowledgeMigrationName = typeof KnowledgeMigrationNameSchema.Type;

export interface KnowledgeMigration {
  readonly id: number;
  readonly name: KnowledgeMigrationName;
  readonly sql: string;
}

/**
 * A ledger row as PostgreSQL returns it. The driver keeps `int4` a number,
 * and a migration id is an `int4`.
 */
export const MigrationIdRowSchema = Schema.Struct({ id: Schema.Int });
export type MigrationIdRow = typeof MigrationIdRowSchema.Type;

export const LedgerPresentRowSchema = Schema.Struct({
  present: Schema.Boolean,
});
export type LedgerPresentRow = typeof LedgerPresentRowSchema.Type;

export const SchemaVersionRowSchema = Schema.Struct({ version: Schema.Int });
export type SchemaVersionRow = typeof SchemaVersionRowSchema.Type;
