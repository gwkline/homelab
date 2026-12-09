import { Effect, Result, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { Statement } from "effect/sql";

import { knowledgeSchemaError } from "./errors.ts";
import {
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
import {
  ChunkUpsertSchema,
  DocumentIdSchema,
  DocumentUpsertSchema,
  DocumentVersionGeneratedSchema,
  DocumentVersionSchema,
  NamespaceRegistrationSchema,
} from "./schema.ts";

/** The row shape a builder keeps until the caller decodes it with `SqlSchema`. */
export type KnowledgeStatement = Statement.Statement<Record<string, unknown>>;

const decodeInput = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  input: S["Type"]
): Effect.Effect<S["Type"], ReturnType<typeof knowledgeSchemaError>> =>
  Effect.fromResult(
    Result.mapError(Schema.decodeUnknownResult(schema)(input), (issue) =>
      knowledgeSchemaError("input", issue.message)
    )
  );

const toStatement = (query: {
  readonly text: string;
  readonly params: readonly unknown[];
}): Effect.Effect<KnowledgeStatement, never, SqlClient.SqlClient> =>
  Effect.gen(function* build() {
    const sql = yield* SqlClient.SqlClient;
    return sql.unsafe<Record<string, unknown>>(query.text, query.params);
  });

const buildStatement =
  <S extends Schema.ConstraintDecoder<unknown>>(
    schema: S,
    toQuery: (input: S["Type"]) => {
      readonly text: string;
      readonly params: readonly unknown[];
    }
  ) =>
  (
    input: S["Type"]
  ): Effect.Effect<
    KnowledgeStatement,
    ReturnType<typeof knowledgeSchemaError>,
    SqlClient.SqlClient
  > =>
    Effect.gen(function* build() {
      const decoded = yield* decodeInput(schema, input);
      return yield* toStatement(toQuery(decoded));
    });

const buildIdStatement =
  (
    toQuery: (id: string) => {
      readonly text: string;
      readonly params: readonly unknown[];
    }
  ) =>
  (
    id: string
  ): Effect.Effect<
    KnowledgeStatement,
    ReturnType<typeof knowledgeSchemaError>,
    SqlClient.SqlClient
  > =>
    Effect.gen(function* build() {
      const decoded = yield* decodeInput(DocumentIdSchema, id);
      return yield* toStatement(toQuery(decoded));
    });

export const buildNamespaceRegistration = buildStatement(
  NamespaceRegistrationSchema,
  namespaceRegistrationQuery
);

export const buildDocumentUpsert = buildStatement(
  DocumentUpsertSchema,
  documentUpsertQuery
);

export const buildDocumentVersionInsert = buildStatement(
  DocumentVersionSchema,
  documentVersionInsertQuery
);

export const buildDocumentVersionInsertGenerated = buildStatement(
  DocumentVersionGeneratedSchema,
  documentVersionInsertGeneratedQuery
);

export const buildDocumentVersionIdLookup = buildIdStatement(
  documentVersionIdLookupQuery
);

export const buildChunkSupersede = buildIdStatement(chunkSupersedeQuery);

export const buildChunkUpsert = buildStatement(
  ChunkUpsertSchema,
  chunkUpsertQuery
);

export const buildDocumentTombstone = buildIdStatement(documentTombstoneQuery);

export const buildDocumentRestore = buildIdStatement(documentRestoreQuery);

export const buildChunkReactivateCurrent = buildIdStatement(
  chunkReactivateCurrentQuery
);
