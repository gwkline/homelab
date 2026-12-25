export {
  KNOWLEDGE_NAMESPACE_PATTERN,
  KNOWLEDGE_MIGRATIONS,
  KNOWLEDGE_MIGRATION_LEDGER_SQL,
  KNOWLEDGE_SCHEMA_VERSION,
  migrateKnowledgeSchema,
  readKnowledgeSchemaVersion,
  readSchemaVersionWith,
  splitMigrationStatements,
} from "./migrations.ts";
export type {
  ChunkUpsertInput,
  DocumentIdInput,
  DocumentUpsertInput,
  DocumentVersionGeneratedInput,
  DocumentVersionInput,
  KnowledgeMigration,
  KnowledgeMigrationName,
  LedgerPresentRow,
  MigrationIdRow,
  NamespaceRegistrationInput,
  SchemaVersionRow,
} from "./schema.ts";
export {
  ChunkUpsertSchema,
  DocumentIdSchema,
  DocumentUpsertSchema,
  DocumentVersionGeneratedSchema,
  DocumentVersionSchema,
  KnowledgeMigrationNameSchema,
  LedgerPresentRowSchema,
  MigrationIdRowSchema,
  NamespaceRegistrationSchema,
  SchemaVersionRowSchema,
} from "./schema.ts";
export {
  KnowledgeSchemaError,
  KnowledgeSchemaErrorKindSchema,
} from "./errors.ts";
export type { KnowledgeSchemaErrorKind } from "./errors.ts";

export type { SchemaQuery } from "./queries.ts";
export {
  chunkReactivateCurrentQuery,
  chunkSupersedeQuery,
  chunkUpsertQuery,
  documentRestoreQuery,
  documentTombstoneQuery,
  documentUpsertQuery,
  documentVersionIdLookupQuery,
  documentVersionInsertGeneratedQuery,
  documentVersionInsertQuery,
  namespaceRegistrationQuery,
} from "./queries.ts";
export type { KnowledgeStatement } from "./statements.ts";
export {
  buildChunkReactivateCurrent,
  buildChunkSupersede,
  buildChunkUpsert,
  buildDocumentRestore,
  buildDocumentTombstone,
  buildDocumentUpsert,
  buildDocumentVersionIdLookup,
  buildDocumentVersionInsert,
  buildDocumentVersionInsertGenerated,
  buildNamespaceRegistration,
} from "./statements.ts";
